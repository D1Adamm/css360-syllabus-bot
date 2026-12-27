"""Check the answers, for one course's Model page. Administrators only.

    GET  /api/courses/{course_id}/answer-check            both versions' answers so far
    PUT  /api/courses/{course_id}/answer-check/questions  replace the questions
    POST /api/courses/{course_id}/answer-check/start      make the missing answers

Every route answers with the full status. See app/answer_check.py.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from app import answer_check, db_courses
from app.auth.dependencies import require_admin
from app.auth.principal import Principal
from app.course_id import assert_valid_course_id
from app.db import db_connection, translate_db_errors
from app.schemas import QUESTION_MAX_LENGTH

router = APIRouter(prefix="/api/courses/{course_id}/answer-check", tags=["answer-check"])


class QuestionsRequest(BaseModel):
    questions: list[Annotated[str, Field(max_length=QUESTION_MAX_LENGTH)]] = Field(..., max_length=20)


def _safe_course_id(course_id: str) -> str:
    try:
        return assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


async def _status(course_id: str) -> dict[str, Any]:
    with translate_db_errors("reading the answer check"):
        return await answer_check.status(course_id)


@router.get("")
async def get_answer_check(course_id: str, principal: Principal = Depends(require_admin)) -> dict[str, Any]:
    return await _status(_safe_course_id(course_id))


@router.put("/questions")
async def save_check_questions(
    course_id: str, request: QuestionsRequest, principal: Principal = Depends(require_admin)
) -> dict[str, Any]:
    safe_course_id = _safe_course_id(course_id)
    try:
        questions = answer_check.clean_questions(request.questions)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    def work() -> bool:
        with db_connection() as connection:
            return db_courses.set_check_questions(connection, safe_course_id, questions)

    with translate_db_errors("saving the check questions"):
        if not await run_in_threadpool(work):
            raise HTTPException(status_code=404, detail=f'Course "{safe_course_id}" was not found.')
    return await _status(safe_course_id)


@router.post("/start")
async def start_answer_check(course_id: str, principal: Principal = Depends(require_admin)) -> dict[str, Any]:
    safe_course_id = _safe_course_id(course_id)
    current = await _status(safe_course_id)
    if current["state"] not in ("idle", "failed"):
        return current
    answer_check.start(safe_course_id)
    return await _status(safe_course_id)
