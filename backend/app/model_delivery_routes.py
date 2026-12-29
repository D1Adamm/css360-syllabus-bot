"""A trained model on its way to the class server, for one course's Model page.

    GET  /api/courses/{course_id}/model-delivery        where the newest version is
    POST /api/courses/{course_id}/model-delivery/retry  install it again after a failure

Administrators only. The training computer sends the files through
`training_queue_routes`. See app/model_delivery.py.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException

from app import model_delivery
from app.auth.dependencies import require_admin
from app.auth.principal import Principal
from app.course_id import assert_valid_course_id
from app.db import translate_db_errors

router = APIRouter(prefix="/api/courses/{course_id}/model-delivery", tags=["model-delivery"])


async def _status(course_id: str) -> dict[str, Any]:
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    with translate_db_errors("reading a model delivery"):
        return await model_delivery.status(safe_course_id)


@router.get("")
async def get_model_delivery(course_id: str, principal: Principal = Depends(require_admin)) -> dict[str, Any]:
    return await _status(course_id)


@router.post("/retry")
async def retry_model_delivery(course_id: str, principal: Principal = Depends(require_admin)) -> dict[str, Any]:
    current = await _status(course_id)
    if not current["canRetry"]:
        return current
    await model_delivery.start_install(current["courseId"], current["version"])
    return await _status(course_id)
