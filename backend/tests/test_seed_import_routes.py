"""The browser import of question/answer pairs: approved, staff only, problems reported."""

from __future__ import annotations

import json
import unittest
from contextlib import contextmanager
from typing import Any, Iterator
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import manual_seed_import
from app.auth.dependencies import current_principal
from app.main import app

from tests.test_classroom_preparation_routes import COURSE, CSRF, participant, professor

URL = f"/api/courses/{COURSE}/seeds/import"


class SeedImportRouteTests(unittest.TestCase):
    def setUp(self) -> None:
        self.calls: list[tuple[str, int, bool]] = []

        @contextmanager
        def fake_connection(**_kwargs: Any) -> Iterator[object]:
            yield object()

        def plan(_conn: Any, course_id: str, seeds: list[Any], *, approved: bool):
            self.calls.append(("plan", len(seeds), approved))
            return manual_seed_import.ImportPlan(course_id, "approved", len(seeds), 0, to_insert=list(seeds))

        def execute(_conn: Any, planned: Any, *, approved: bool):
            self.calls.append(("execute", len(planned.to_insert), approved))
            return manual_seed_import.ImportResult(inserted=len(planned.to_insert), approved_course_seeds=7)

        for target, new in (
            ("app.seed_import_routes.db_connection", fake_connection),
            ("app.seed_import_routes.manual_seed_import.plan_import", plan),
            ("app.seed_import_routes.manual_seed_import.execute_import", execute),
        ):
            patcher = patch(target, new=new)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.client = TestClient(app)
        self.addCleanup(lambda: app.dependency_overrides.pop(current_principal, None))

    def post(self, data: Any) -> Any:
        return self.client.post(URL, json={"fileText": json.dumps(data)}, headers=CSRF)

    def test_staff_import_is_stored_approved(self) -> None:
        app.dependency_overrides[current_principal] = lambda: professor(COURSE)
        response = self.post([{"question": "When is the final?", "answer": "Week 11."},
                              {"question": "Late policy?", "answer": "10% a day."}])
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {"inserted": 2, "skipped": 0, "failed": 0, "approvedCourseSeeds": 7})
        self.assertEqual(self.calls, [("plan", 2, True), ("execute", 2, True)])

    def test_a_bad_file_lists_its_problems_and_writes_nothing(self) -> None:
        app.dependency_overrides[current_principal] = lambda: professor(COURSE)
        response = self.post([{"question": "No answer here?"}])
        self.assertEqual(response.status_code, 422)
        self.assertIn("problems", response.json()["detail"])
        self.assertEqual(self.calls, [])

    def test_students_cannot_import(self) -> None:
        app.dependency_overrides[current_principal] = lambda: participant(COURSE)
        self.assertIn(self.post([{"question": "Q?", "answer": "A."}]).status_code, (401, 403))
        self.assertEqual(self.calls, [])
