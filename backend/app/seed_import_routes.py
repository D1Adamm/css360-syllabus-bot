"""Import a course's question-and-answer pairs from a JSON file, from the browser.

    POST /api/courses/{course_id}/seeds/import

Course staff only. The body carries the file's text; the format and every rule
are `manual_seed_import`'s (the same as `scripts/import_manual_seeds.py
--approved`): a JSON list of `{question, answer, category?, sourceSection?}`,
duplicates of stored questions skipped, every row staff-authored (`prototype`)
and approved.

Approved means two things here, as everywhere: students see the question (the
Compare page may suggest it, and it is prepared for class), and the pair is
training data. The answer is never shown to anyone on Compare: every answer a
student sees there comes from the four model pipelines.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from app import manual_seed_import
from app.auth.dependencies import require_course_staff
from app.auth.principal import Principal
from app.course_id import assert_valid_course_id
from app.db import db_connection, translate_db_errors

router = APIRouter(prefix="/api/courses/{course_id}/seeds", tags=["seeds"])

#: Far beyond any hand-written set; a bound on the request, not a target.
MAX_FILE_CHARACTERS = 2_000_000


class SeedImportRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    file_text: str = Field(..., alias="fileText", max_length=MAX_FILE_CHARACTERS)


@router.post("/import")
async def import_course_seeds(
    course_id: str,
    request: SeedImportRequest,
    principal: Principal = Depends(require_course_staff),
) -> dict[str, Any]:
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    try:
        seeds = manual_seed_import.parse_seed_file(request.file_text)
    except manual_seed_import.ImportValidationError as exc:
        first = exc.problems[0] if exc.problems else "The file could not be read."
        more = len(exc.problems) - 1
        message = f"Nothing was imported. {first}" + (f" (and {more} more problem{'s' if more != 1 else ''})" if more > 0 else "")
        raise HTTPException(
            status_code=422,
            detail={"code": "seed_import_invalid", "message": message, "problems": exc.problems[:20]},
        ) from exc

    def work() -> manual_seed_import.ImportResult:
        with db_connection() as connection:
            plan = manual_seed_import.plan_import(connection, safe_course_id, seeds, approved=True)
            return manual_seed_import.execute_import(connection, plan, approved=True)

    try:
        with translate_db_errors("importing questions"):
            result = await run_in_threadpool(work)
    except manual_seed_import.ImportValidationError as exc:
        raise HTTPException(status_code=404, detail=exc.problems[0]) from exc

    return {
        "inserted": result.inserted,
        "skipped": result.skipped,
        "failed": len(result.failed),
        "approvedCourseSeeds": result.approved_course_seeds,
    }
