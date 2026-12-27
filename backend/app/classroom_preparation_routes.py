"""Classroom preparation for one course: status, question selection, start, stop.

Course staff only: an administrator, or a professor holding a membership in
the course in the path. The professor and administrator pages call the same
four routes. Selecting a question changes nothing a student sees by itself;
once all of an approved question's answers are prepared, the Compare page
offers it first (see the last route below).

    GET  /api/courses/{course_id}/classroom-preparation            status
    PUT  /api/courses/{course_id}/classroom-preparation/questions  replace the selection
    POST /api/courses/{course_id}/classroom-preparation/start      start or resume
    POST /api/courses/{course_id}/classroom-preparation/stop       stop gracefully

Every route answers with the full status, so the page never has to guess
what a write changed.

One more route, for anyone with access to the course (students included):

    GET  /api/courses/{course_id}/instant-questions   approved questions whose answers are all prepared

The Compare page offers these first among its suggestions, and as buttons when
the server is too busy to start a new answer. Only approved questions are
listed, so a student never sees a draft through it.
"""

from __future__ import annotations

import logging
import time
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from app import answer_cache, classroom_preparation, db_classroom_questions, db_courses
from app.auth.dependencies import require_course_access, require_course_staff
from app.auth.principal import Principal
from app.course_id import assert_valid_course_id
from app.db import db_connection, translate_db_errors
from app.error_classification import ClassifiedHTTPException

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/courses/{course_id}/classroom-preparation", tags=["classroom-preparation"])

#: More than any course has questions; a bound on the request body, not a target.
MAX_SELECTED_QUESTIONS = 500


class SelectionRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    seed_ids: list[str] = Field(..., alias="seedIds", max_length=MAX_SELECTED_QUESTIONS)


def _safe_course_id(course_id: str) -> str:
    try:
        return assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _acting_user_id(principal: Principal) -> str | None:
    """The staff member's id when it is a real account id, else None."""
    user = getattr(principal, "user", None)
    raw = getattr(user, "user_id", None)
    try:
        return str(uuid.UUID(str(raw)))
    except (ValueError, TypeError, AttributeError):
        return None


async def _status(course_id: str) -> dict[str, Any]:
    with translate_db_errors("reading classroom preparation"):
        return await classroom_preparation.course_status(course_id)


def _require_course(course_id: str) -> None:
    with db_connection() as connection:
        if not db_courses.course_exists(connection, course_id):
            raise HTTPException(status_code=404, detail=f'Course "{course_id}" was not found.')


@router.get("")
async def get_classroom_preparation(
    course_id: str, principal: Principal = Depends(require_course_staff)
) -> dict[str, Any]:
    return await _status(_safe_course_id(course_id))


@router.put("/questions")
async def select_classroom_questions(
    course_id: str,
    request: SelectionRequest,
    principal: Principal = Depends(require_course_staff),
) -> dict[str, Any]:
    safe_course_id = _safe_course_id(course_id)
    selected_by = _acting_user_id(principal)

    def work() -> None:
        with db_connection() as connection:
            if not db_courses.course_exists(connection, safe_course_id):
                raise HTTPException(status_code=404, detail=f'Course "{safe_course_id}" was not found.')
            db_classroom_questions.replace_selection(
                connection, safe_course_id, request.seed_ids, selected_by=selected_by
            )

    try:
        with translate_db_errors("saving the classroom question selection"):
            await run_in_threadpool(work)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    # Students' requests must see the new selection at once, not in 30 seconds.
    answer_cache.invalidate_selection(safe_course_id)
    return await _status(safe_course_id)


@router.post("/start")
async def start_classroom_preparation(
    course_id: str, principal: Principal = Depends(require_course_staff)
) -> dict[str, Any]:
    safe_course_id = _safe_course_id(course_id)
    try:
        with translate_db_errors("starting classroom preparation"):
            await run_in_threadpool(_require_course, safe_course_id)
            await classroom_preparation.start(safe_course_id, started_by=_acting_user_id(principal))
    except classroom_preparation.PreparationRefused as refused:
        raise ClassifiedHTTPException(
            status_code=409, code=f"preparation_{refused.code}", message=refused.message
        ) from refused
    return await _status(safe_course_id)


@router.post("/stop")
async def stop_classroom_preparation(
    course_id: str, principal: Principal = Depends(require_course_staff)
) -> dict[str, Any]:
    safe_course_id = _safe_course_id(course_id)
    await classroom_preparation.request_stop(safe_course_id)
    return await _status(safe_course_id)


# --------------------------------------------------------------------------- #
# Instant questions, for the Compare page
# --------------------------------------------------------------------------- #

student_router = APIRouter(prefix="/api/courses/{course_id}", tags=["classroom-preparation"])

#: Most questions the page is told answer at once. It suggests the first dozen,
#: and looks through all of them for one close to a question that has to wait.
MAX_INSTANT_QUESTIONS = 50
#: How long one course's list is reused; every student's page asks for it.
INSTANT_MEMO_SECONDS = 60.0

_instant_memo: dict[str, tuple[float, list[str]]] = {}


def reset_instant_memo() -> None:
    _instant_memo.clear()


def instant_questions_from_plan(plan: classroom_preparation.Plan, limit: int = MAX_INSTANT_QUESTIONS) -> list[str]:
    """Approved questions with every expected approach's answer ready, in preparation order."""
    expected = plan.expected_conditions()
    if not expected:
        return []
    questions: list[str] = []
    for question in plan.questions:
        if question.get("reviewStatus") != "approved":
            continue
        if all(plan.answers[(question["seedId"], c)] == classroom_preparation.READY for c in expected):
            questions.append(question["question"])
            if len(questions) >= limit:
                break
    return questions


@student_router.get("/instant-questions")
async def get_instant_questions(
    course_id: str, principal: Principal = Depends(require_course_access)
) -> dict[str, Any]:
    safe_course_id = _safe_course_id(course_id)
    if not answer_cache.cache_enabled() or classroom_preparation.current_mode().is_gpu:
        return {"questions": []}
    memo = _instant_memo.get(safe_course_id)
    if memo is not None and time.monotonic() - memo[0] < INSTANT_MEMO_SECONDS:
        return {"questions": memo[1]}
    try:
        plan = await classroom_preparation.build_plan(safe_course_id, display=True)
        questions = instant_questions_from_plan(plan)
    except Exception:  # noqa: BLE001 - a convenience: never an error on the Compare page
        logger.warning("instant questions: could not list for %s", safe_course_id, exc_info=True)
        questions = []
    _instant_memo[safe_course_id] = (time.monotonic(), questions)
    return {"questions": questions}
