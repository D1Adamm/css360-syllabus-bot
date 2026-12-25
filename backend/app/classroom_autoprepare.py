"""Automatic classroom preparation: no professor has to select or press anything.

Every course's approved questions are prepared on their own, at night. The
same check every few minutes does all of it:

1. Outside the preparation hours (`CLASSROOM_AUTO_PREPARE_HOURS`, server local
   time, default 22-6), nothing starts, and an automatic run still going when
   the hours end is stopped gracefully so it never competes with a class.
2. Inside them, each course's approved questions are added to its selection,
   in the order the Compare page suggests them (newest first, the same order
   the suggestions are taken from), until the selection holds
   `CLASSROOM_AUTO_PREPARE_MAX_QUESTIONS` (default 50). Staff selections are
   never removed or reordered; an automatic one is recorded with no
   `selected_by`.
3. The first course with an answer missing or out of date is prepared through
   the ordinary run (`classroom_preparation.start`), with everything that run
   already does: one generation at a time, a background turn in the queue,
   waiting for quiet, stopping cleanly. One course at a time; the next check
   moves on to the next course once that run has ended.

A changed model, syllabus, prompt or question changes the answers'
fingerprints, so it shows up as "out of date" and is redone the next night; a
newly approved question is added the next night. A course whose automatic run
ended without finishing is not retried for an hour.

Only approved questions are selected automatically: they are the ones students
already see (and the Compare page suggests), so preparing them changes nothing
about what a student is shown. It never selects drafts or a student's
unreviewed contribution.

Off unless the answer cache is on (`ANSWER_CACHE_ENABLED`); `CLASSROOM_AUTO_PREPARE=false`
turns only this part off. Nothing runs in GPU mode.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from datetime import datetime
from typing import Any, Callable

from starlette.concurrency import run_in_threadpool

from app import answer_cache, classroom_preparation, db_classroom_questions
from app.db import db_connection
from app.generation_mode import current_mode
from app.config import is_test_mode

logger = logging.getLogger("app.generation_queue.autoprepare")

ENABLED_ENV = "CLASSROOM_AUTO_PREPARE"
HOURS_ENV = "CLASSROOM_AUTO_PREPARE_HOURS"
MAX_QUESTIONS_ENV = "CLASSROOM_AUTO_PREPARE_MAX_QUESTIONS"
CHECK_SECONDS_ENV = "CLASSROOM_AUTO_PREPARE_CHECK_SECONDS"

DEFAULT_HOURS = (22, 6)
DEFAULT_MAX_QUESTIONS = 50
DEFAULT_CHECK_SECONDS = 600.0
RETRY_SECONDS = 3600.0


def auto_prepare_enabled() -> bool:
    raw = (os.getenv(ENABLED_ENV) or "").strip().lower()
    if raw in {"0", "false", "no", "off"}:
        return False
    return answer_cache.cache_enabled()


def parse_hours(raw: str | None) -> tuple[int, int]:
    """`"22-6"` -> (22, 6). Anything unreadable is the default."""
    try:
        start_text, end_text = (raw or "").split("-", 1)
        start, end = int(start_text), int(end_text)
    except ValueError:
        return DEFAULT_HOURS
    if not (0 <= start <= 23 and 0 <= end <= 24):
        return DEFAULT_HOURS
    return start, end


def preparation_hours() -> tuple[int, int]:
    return parse_hours(os.getenv(HOURS_ENV))


def in_hours(hour: int, hours: tuple[int, int]) -> bool:
    """Whether a local hour falls in [start, end), wrapping past midnight."""
    start, end = hours
    if start == end:
        return True
    if start < end:
        return start <= hour < end
    return hour >= start or hour < end


def max_questions() -> int:
    try:
        return max(0, int((os.getenv(MAX_QUESTIONS_ENV) or "").strip() or DEFAULT_MAX_QUESTIONS))
    except ValueError:
        return DEFAULT_MAX_QUESTIONS


def check_seconds() -> float:
    try:
        return max(0.0, float((os.getenv(CHECK_SECONDS_ENV) or "").strip() or DEFAULT_CHECK_SECONDS))
    except ValueError:
        return DEFAULT_CHECK_SECONDS


def choose_automatic(listing: list[dict[str, Any]], cap: int) -> list[str]:
    """Which approved questions to add, in suggestion order, so the selection reaches `cap`.

    `listing` is `list_course_questions` (newest first, the order the Compare
    page takes its suggestions from). Questions with the same wording count
    once, as they share stored answers.
    """
    selected = [item for item in listing if item["selected"] and item["eligible"]]
    seen = {answer_cache.question_key(item["question"]) for item in selected}
    room = cap - len(selected)
    chosen: list[str] = []
    for item in listing:
        if room <= 0:
            break
        if item["selected"] or not item["eligible"] or item["reviewStatus"] != "approved":
            continue
        key = answer_cache.question_key(item["question"])
        if key in seen:
            continue
        seen.add(key)
        chosen.append(item["seedId"])
        room -= 1
    return chosen


def needs_work(plan: classroom_preparation.Plan) -> bool:
    return any(
        plan.answers[(question["seedId"], condition)]
        in (classroom_preparation.MISSING, classroom_preparation.OUTDATED)
        for question in plan.questions
        for condition in classroom_preparation.CONDITIONS
    )


# --------------------------------------------------------------------------- #
# The check
# --------------------------------------------------------------------------- #

#: The course whose run this module started, while it may still be running.
_auto_course: str | None = None
#: course id -> monotonic time of the last automatic start.
_last_start: dict[str, float] = {}


def reset_for_tests() -> None:
    global _auto_course
    _auto_course = None
    _last_start.clear()


def _course_ids() -> list[str]:
    with db_connection() as connection:
        return db_classroom_questions.list_course_ids(connection)


def _sync_selection(course_id: str, cap: int) -> int:
    with db_connection() as connection:
        listing = db_classroom_questions.list_course_questions(connection, course_id)
    chosen = choose_automatic(listing, cap)
    if not chosen:
        return 0
    with db_connection() as connection:
        return db_classroom_questions.add_to_selection(connection, course_id, chosen)


async def check_once(*, now: Callable[[], datetime] = lambda: datetime.now().astimezone()) -> str:
    """One check. Returns what it did, for the log and the tests."""
    global _auto_course
    active = classroom_preparation.active_run()
    if active is None:
        _auto_course = None

    if not auto_prepare_enabled() or current_mode().is_gpu:
        return "off"

    if not in_hours(now().hour, preparation_hours()):
        if active is not None and active.course_id == _auto_course:
            await classroom_preparation.request_stop(active.course_id)
            logger.info("classroom auto-prepare: course=%s stopped at the end of preparation hours", active.course_id)
            return "stopped"
        return "outside_hours"

    if active is not None:
        return "busy"

    cap = max_questions()
    for course_id in await run_in_threadpool(_course_ids):
        last = _last_start.get(course_id)
        if last is not None and time.monotonic() - last < RETRY_SECONDS:
            continue
        try:
            added = await run_in_threadpool(_sync_selection, course_id, cap)
            if added:
                answer_cache.invalidate_selection(course_id)
                logger.info("classroom auto-prepare: course=%s selected %d approved question(s)", course_id, added)
            plan = await classroom_preparation.build_plan(course_id)
            if not needs_work(plan):
                continue
            _last_start[course_id] = time.monotonic()
            await classroom_preparation.start(course_id, started_by=None)
        except classroom_preparation.PreparationRefused as refused:
            logger.info("classroom auto-prepare: course=%s not started (%s)", course_id, refused.code)
            if refused.code == "another_course":
                return "busy"
            continue
        except Exception:  # noqa: BLE001 - one course's problem must not stop the others
            logger.warning("classroom auto-prepare: course=%s check failed", course_id, exc_info=True)
            continue
        _auto_course = course_id
        logger.info("classroom auto-prepare: course=%s started", course_id)
        return "started"
    return "idle"


async def auto_prepare_monitor(interval_seconds: float, *, iterations: int | None = None) -> None:
    count = 0
    while iterations is None or count < iterations:
        try:
            await check_once()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - the monitor must outlive any one check
            logger.warning("classroom auto-prepare: check failed", exc_info=True)
        count += 1
        await asyncio.sleep(interval_seconds)


def start_auto_prepare_monitor() -> asyncio.Task[None] | None:
    """Start the periodic check, or None under tests, without a database, or at interval 0."""
    interval = check_seconds()
    if is_test_mode() or interval <= 0 or not (os.getenv("DATABASE_URL") or "").strip():
        return None
    return asyncio.create_task(auto_prepare_monitor(interval))
