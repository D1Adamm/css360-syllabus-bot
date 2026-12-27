"""Check the answers: a new model version beside the one in class.

Before an administrator gives a new version to the class, it and the version
the class has answer the same few questions, and the Model page shows the
answers next to each other. Nothing here changes what a student gets.

- The questions are the course's own short list (`courses.check_questions`),
  edited on the Model page, so every new version meets the same ones.
- An answer is made exactly as the class would get it: the classroom prompt,
  retrieval and length limit, with the version named instead of resolved.
- Every generation takes a background turn in the generation queue and starts
  only after the same quiet period classroom preparation waits for, so
  students always go first.
- The new version goes first and the one in class last, which leaves the
  class's model loaded when both had to answer.
- Answers live in this process only. They are a few minutes' work, a restart
  is when prompts and code change, and nothing else reads them. The syllabus
  index is part of the key, so a new syllabus asks again.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from typing import Any

from starlette.concurrency import run_in_threadpool

from app import db_courses, db_models
from app.answer_cache import question_key
from app.answer_identity import index_fingerprint
from app.classroom_preparation import wait_until_quiet
from app.course_model_resolution import resolve_course_model_version, select_servable_version
from app.db import db_connection
from app.finetuned_client import generate_finetuned_response
from app.finetuned_rag import generate_course_finetuned_rag_answer
from app.generation_mode import current_mode
from app.generation_queue import background_generation
from app.grounded_generation import CLASSROOM_NUM_PREDICT

# A child of the generation queue's logger, so INFO lines reach the journal.
logger = logging.getLogger("app.generation_queue.answer_check")

#: The approaches a new version changes. Base and RAG use no course model.
CONDITIONS = ("fineTuned", "fineTunedRag")
MAX_QUESTIONS = 5
STARTING_QUESTIONS = (
    "Is there extra credit?",
    "What happens if I skip the first week of class?",
    "What happens if I turn something in late?",
)
#: A service that is down fails every answer; there is no point asking them all.
MAX_CONSECUTIVE_FAILURES = 2

PROBLEM_FAILED = "failed"
PROBLEM_GPU = "gpu_mode"

#: (course, version, condition, question key, syllabus index)
Key = tuple[str, str, str, str, str | None]


@dataclass
class Run:
    course_id: str
    task: "asyncio.Task[None] | None" = None
    #: Read and written by `wait_until_quiet`: nothing stops a check early,
    #: and "quiet" or "starter" says what it is holding off for.
    stopping: bool = False
    waiting: str | None = None
    attempted: set[Key] = field(default_factory=set)


@dataclass(frozen=True)
class Plan:
    questions: list[str]
    #: The version in class, or None before the first one is given.
    current: str | None
    #: The newer version waiting to be given to the class, or None.
    new: str | None
    index: str | None

    def key(self, course_id: str, version: str, condition: str, question: str) -> Key:
        index = self.index if condition == "fineTunedRag" else None
        return (course_id, version, condition, question_key(question), index)

    def keys(self, course_id: str) -> list[tuple[Key, str]]:
        """Every answer the page shows, in the order they are made."""
        if self.new is None:
            return []
        return [
            (self.key(course_id, version, condition, question), question)
            for version in (self.new, self.current)
            if version is not None
            for question in self.questions
            for condition in CONDITIONS
        ]


_answers: dict[Key, str] = {}
_runs: dict[str, Run] = {}
#: Why a course's last run ended with answers missing.
_problems: dict[str, str] = {}


def reset_for_tests() -> None:
    _answers.clear()
    _runs.clear()
    _problems.clear()


def clean_questions(questions: list[str]) -> list[str]:
    """The list as it is saved: trimmed, and the same question only once."""
    cleaned: dict[str, str] = {}
    for question in questions:
        text = " ".join(question.split())
        if text:
            cleaned.setdefault(question_key(text), text)
    if not cleaned:
        raise ValueError("Keep at least one question.")
    if len(cleaned) > MAX_QUESTIONS:
        raise ValueError(f"Keep it to {MAX_QUESTIONS} questions.")
    return list(cleaned.values())


def _number(version: str) -> int:
    digits = version[1:]
    return int(digits) if version.startswith("v") and digits.isdigit() else 0


def versions_to_compare(registry: dict[str, Any] | None) -> tuple[str | None, str | None]:
    """`(in class, new)`, by the rule the Model page uses for "Next"."""
    if not registry:
        return None, None
    current, _source = select_servable_version(registry)
    ready = [
        version
        for version, record in (registry.get("versions") or {}).items()
        if isinstance(record, dict) and record.get("status") == "ready"
    ]
    newest = max(ready, key=_number, default=None)
    if newest is None or (current is not None and _number(newest) <= _number(current)):
        return current, None
    return current, newest


def _read(course_id: str) -> Plan:
    with db_connection() as connection:
        saved = db_courses.get_check_questions(connection, course_id)
        registry = db_models.get_model_registry(connection, course_id)
    current, new = versions_to_compare(registry)
    return Plan(saved or list(STARTING_QUESTIONS), current, new, index_fingerprint(course_id))


async def status(course_id: str) -> dict[str, Any]:
    """Everything the page shows. Reads only."""
    plan = await run_in_threadpool(_read, course_id)
    keys = [key for key, _question in plan.keys(course_id)]
    ready = sum(key in _answers for key in keys)
    run = _runs.get(course_id)
    if plan.new is None:
        state = "none"
    elif ready == len(keys):
        state = "ready"
    elif run is not None:
        state = "running"
    elif course_id in _problems:
        state = "failed"
    else:
        state = "idle"
    return {
        "courseId": course_id,
        "state": state,
        "waiting": bool(run and run.waiting),
        "problem": _problems.get(course_id) if state == "failed" else None,
        "current": plan.current,
        "new": plan.new,
        "ready": ready,
        "total": len(keys),
        "maxQuestions": MAX_QUESTIONS,
        "questions": [
            {
                "question": question,
                "answers": {
                    condition: {
                        side: _answers.get(plan.key(course_id, version, condition, question)) if version else None
                        for side, version in (("current", plan.current), ("new", plan.new))
                    }
                    for condition in CONDITIONS
                },
            }
            for question in plan.questions
        ],
    }


async def _generate(course_id: str, version: str, condition: str, question: str) -> str:
    """One answer from one named version, made the way the classroom routes make it."""
    if condition == "fineTuned":
        await run_in_threadpool(resolve_course_model_version, course_id, version)
        result = await generate_finetuned_response(
            question,
            course_id=course_id,
            model_version=version,
            max_new_tokens=CLASSROOM_NUM_PREDICT,
        )
    else:
        result = await generate_course_finetuned_rag_answer(
            course_id, question, model_version=version, concise=True
        )
    return result["answer"]


async def _work(run: Run) -> None:
    course_id = run.course_id
    failures = 0
    while True:
        # Read again every time: the list may have been edited, or the new
        # version given to the class, since the last answer.
        plan = await run_in_threadpool(_read, course_id)
        wanted = plan.keys(course_id)
        # Answers of versions that are no longer compared are not needed again.
        for key in [k for k in _answers if k[0] == course_id and k[1] not in (plan.current, plan.new)]:
            del _answers[key]
        item = next(((k, q) for k, q in wanted if k not in _answers and k not in run.attempted), None)
        if item is None:
            if any(key not in _answers for key, _question in wanted):
                _problems[course_id] = PROBLEM_FAILED
            return
        await wait_until_quiet(run)
        if current_mode().is_gpu:
            # Those answers would come from another engine, which may not hold
            # the new version at all.
            _problems[course_id] = PROBLEM_GPU
            return
        key, question = item
        _course, version, condition, _question, _index = key
        run.attempted.add(key)
        try:
            with background_generation():
                _answers[key] = await _generate(course_id, version, condition, question)
            failures = 0
        except Exception as exc:  # noqa: BLE001 - one answer missing is shown as missing
            failures += 1
            logger.warning(
                "answer check: course=%s version=%s condition=%s failed (%s)",
                course_id, version, condition, getattr(exc, "code", None) or exc.__class__.__name__,
            )
            if failures >= MAX_CONSECUTIVE_FAILURES:
                _problems[course_id] = PROBLEM_FAILED
                return


async def _run(run: Run) -> None:
    try:
        await _work(run)
    except Exception:  # noqa: BLE001 - a run always ends in a state the page can show
        logger.exception("answer check: run for %s failed", run.course_id)
        _problems[run.course_id] = PROBLEM_FAILED
    finally:
        if _runs.get(run.course_id) is run:
            del _runs[run.course_id]


def start(course_id: str) -> None:
    """Make the answers that are missing. Does nothing while that is under way."""
    if course_id in _runs:
        return
    _problems.pop(course_id, None)
    run = Run(course_id)
    _runs[course_id] = run
    run.task = asyncio.create_task(_run(run))


async def shutdown() -> None:
    tasks = [run.task for run in _runs.values() if run.task is not None]
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
