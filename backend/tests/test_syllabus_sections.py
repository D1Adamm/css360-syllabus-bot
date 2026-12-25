"""The syllabus headings a student can pick from when adding a question."""

from __future__ import annotations

import unittest
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from app.auth.dependencies import current_principal
from app.auth.principal import Participant, Principal
from app.main import app

COURSE = "css-360-winter-2026-a7rp"


class SyllabusSectionsTests(unittest.TestCase):
    def setUp(self) -> None:
        app.dependency_overrides[current_principal] = lambda: Principal(
            participant=Participant(participant_id="p", course_id=COURSE, session_id="s")
        )
        self.addCleanup(app.dependency_overrides.clear)
        self.client = TestClient(app)

    def read(self, index: object) -> list[str]:
        storage = MagicMock(load_index=MagicMock(return_value=index))
        with patch("app.main.get_course_artifact_storage", return_value=storage):
            response = self.client.get(f"/api/courses/{COURSE}/syllabus/sections")
        self.assertEqual(response.status_code, 200)
        return response.json()["sections"]

    def test_each_heading_once_in_the_order_of_the_syllabus(self) -> None:
        titles = ["General", "Grading", "Late work", "Grading", " ", "Exams"]
        self.assertEqual(
            self.read({"chunks": [{"sectionTitle": title} for title in titles]}),
            ["Grading", "Late work", "Exams"],
        )

    def test_empty_without_a_syllabus(self) -> None:
        self.assertEqual(self.read(None), [])

    def test_only_for_people_in_the_course(self) -> None:
        response = self.client.get("/api/courses/css-350-spring-2026-n3h9/syllabus/sections")
        self.assertEqual(response.status_code, 403)
