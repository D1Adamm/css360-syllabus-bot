"""Check the answers: the questions, the two versions, and students first."""

from __future__ import annotations

import asyncio
import os
import time
import unittest
from contextlib import contextmanager
from functools import partial
from types import SimpleNamespace
from typing import Any, Iterator
from unittest.mock import patch

import psycopg
from fastapi.testclient import TestClient

from app import answer_check
from app.auth.dependencies import current_principal
from app.auth.principal import Participant, Principal, StaffUser
from app.generation_queue import generation_slot, get_generation_queue, is_background_generation, reset_generation_queue_for_tests
from app.main import app

COURSE = "css-360-winter-2026-a7rp"
BASE = f"/api/courses/{COURSE}/answer-check"
HEADERS = {"X-Requested-With": "SyllabusModelLab"}


def staff(role: str) -> Principal:
    return Principal(user=StaffUser(user_id="u", email="a@example.edu", display_name="A", role=role,
                                    course_ids=frozenset({COURSE}), session_id="s"))


def registry(**versions: tuple[str, str]) -> dict[str, Any]:
    return {"versions": {v: {"status": s, "deployment": d} for v, (s, d) in versions.items()}}


class Rules(unittest.TestCase):
    def test_which_two_versions_are_compared(self) -> None:
        compare = answer_check.versions_to_compare
        self.assertEqual(compare(None), (None, None))
        self.assertEqual(compare(registry(v1=("ready", "online"))), ("v1", None))
        self.assertEqual(compare(registry(v1=("ready", "offline"))), (None, "v1"))
        self.assertEqual(compare(registry(v2=("ready", "online"), v3=("training", "offline"))), ("v2", None))
        # By number, not by spelling, and never an older version.
        self.assertEqual(compare(registry(v2=("ready", "online"), v9=("ready", "offline"), v10=("ready", "offline"))), ("v2", "v10"))
        self.assertEqual(compare(registry(v2=("ready", "online"), v1=("ready", "offline"))), ("v2", None))

    def test_the_saved_list_is_trimmed_and_has_no_repeats(self) -> None:
        self.assertEqual(answer_check.clean_questions(["  Is there  extra credit? ", "", "Is there extra credit?"]), ["Is there extra credit?"])
        for bad in ([], ["  "], [f"Question {n}?" for n in range(answer_check.MAX_QUESTIONS + 1)]):
            with self.assertRaises(ValueError):
                answer_check.clean_questions(bad)


class AnswerCheckRoutes(unittest.TestCase):
    def setUp(self) -> None:
        answer_check.reset_for_tests()
        reset_generation_queue_for_tests()
        self.addCleanup(answer_check.reset_for_tests)
        self.addCleanup(reset_generation_queue_for_tests)
        self.registry: dict[str, Any] | None = registry(v2=("ready", "online"), v3=("ready", "offline"))
        self.saved: list[str] = []
        self.exists = True
        self.index = "index-1"
        self.gpu = False
        self.calls: list[tuple[str, str, str]] = []
        self.options: list[dict[str, Any]] = []
        self.background: list[bool] = []
        self.order: list[str] = []
        self.failing: set[str] = set()

        @contextmanager
        def connection(**_kwargs: Any) -> Iterator[object]:
            yield object()

        def save(_conn: Any, _course: str, questions: list[str]) -> bool:
            if self.exists:
                self.saved = questions
            return self.exists

        async def make(condition: str, version: str, question: str, options: dict[str, Any]) -> dict[str, Any]:
            self.calls.append((version, condition, question))
            self.options.append(options)
            self.background.append(is_background_generation())
            async with generation_slot(condition):
                self.order.append("check")
                await asyncio.sleep(0.01)
                if version in self.failing:
                    raise RuntimeError("down")
            return {"answer": f"{version} {condition}: {question}"}

        async def fine_tuned(question: str, *, course_id: str, model_version: str, **options: Any) -> dict[str, Any]:
            return await make("fineTuned", model_version, question, options)

        async def fine_tuned_rag(course_id: str, question: str, *, model_version: str, **options: Any) -> dict[str, Any]:
            return await make("fineTunedRag", model_version, question, options)

        for target, new in (
            ("app.answer_check.db_connection", connection),
            ("app.answer_check_routes.db_connection", connection),
            ("app.answer_check.db_courses.get_check_questions", lambda _c, _id: list(self.saved)),
            ("app.answer_check.db_courses.set_check_questions", save),
            ("app.answer_check.db_models.get_model_registry", lambda _c, _id: self.registry),
            ("app.answer_check.index_fingerprint", lambda _id: self.index),
            ("app.answer_check.resolve_course_model_version", lambda _id, version: {"version": version}),
            ("app.answer_check.current_mode", lambda: SimpleNamespace(is_gpu=self.gpu)),
            ("app.answer_check.generate_finetuned_response", fine_tuned),
            ("app.answer_check.generate_course_finetuned_rag_answer", fine_tuned_rag),
            ("app.classroom_preparation.POLL_SECONDS", 0.005),
        ):
            patcher = patch(target, new=new)
            patcher.start()
            self.addCleanup(patcher.stop)
        env = patch.dict(os.environ, {"CLASSROOM_PREP_QUIET_SECONDS": "0"})
        env.start()
        self.addCleanup(env.stop)
        app.dependency_overrides[current_principal] = lambda: staff("admin")
        self.addCleanup(app.dependency_overrides.pop, current_principal, None)
        self.client = TestClient(app, headers=HEADERS)
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)

    def status(self) -> dict[str, Any]:
        response = self.client.get(BASE)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def start(self) -> dict[str, Any]:
        response = self.client.post(f"{BASE}/start")
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def finish(self) -> dict[str, Any]:
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            status = self.status()
            if status["state"] != "running":
                return status
            time.sleep(0.01)
        self.fail("the check did not finish")

    def test_both_versions_answer_every_question_the_way_the_class_gets_it(self) -> None:
        before = self.status()
        self.assertEqual((before["state"], before["current"], before["new"], before["ready"], before["total"]), ("idle", "v2", "v3", 0, 12))
        self.assertEqual([q["question"] for q in before["questions"]], list(answer_check.STARTING_QUESTIONS))
        self.start()
        after = self.finish()
        self.assertEqual((after["state"], after["ready"]), ("ready", 12))
        question = answer_check.STARTING_QUESTIONS[0]
        self.assertEqual(after["questions"][0]["answers"], {
            "fineTuned": {"current": f"v2 fineTuned: {question}", "new": f"v3 fineTuned: {question}"},
            "fineTunedRag": {"current": f"v2 fineTunedRag: {question}", "new": f"v3 fineTunedRag: {question}"},
        })
        self.assertEqual([version for version, _c, _q in self.calls], ["v3"] * 6 + ["v2"] * 6)
        self.assertTrue(all(self.background))
        self.assertEqual({str(o) for o in self.options}, {"{'max_new_tokens': 128}", "{'concise': True}"})
        # Asking again makes nothing twice.
        self.start()
        self.assertEqual((self.finish()["state"], len(self.calls)), ("ready", 12))

    def test_a_course_with_nothing_new_has_nothing_to_check(self) -> None:
        self.registry = registry(v2=("ready", "online"))
        self.assertEqual((self.start()["state"], self.calls), ("none", []))

    def test_the_first_version_is_shown_alone(self) -> None:
        self.registry = registry(v1=("ready", "offline"))
        self.start()
        after = self.finish()
        self.assertEqual((after["current"], after["new"], after["total"], after["state"]), (None, "v1", 6, "ready"))
        self.assertIsNone(after["questions"][0]["answers"]["fineTuned"]["current"])

    def test_a_changed_question_or_syllabus_asks_only_what_is_missing(self) -> None:
        self.start()
        self.finish()
        first, second, _third = answer_check.STARTING_QUESTIONS
        response = self.client.put(f"{BASE}/questions", json={"questions": [first, second, " Do I get  credit if I skip standup? "]})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual((response.json()["state"], response.json()["ready"]), ("idle", 8))
        self.assertEqual(self.saved[2], "Do I get credit if I skip standup?")
        self.start()
        self.assertEqual((self.finish()["state"], len(self.calls)), ("ready", 16))
        # Only Fine-Tuned + RAG reads the syllabus.
        self.index = "index-2"
        self.assertEqual(self.status()["ready"], 6)

    def test_saving_refuses_a_bad_list_and_an_unknown_course(self) -> None:
        for questions in ([], ["a?", "b?", "c?", "d?", "e?", "f?"], ["x" * 2001]):
            self.assertEqual(self.client.put(f"{BASE}/questions", json={"questions": questions}).status_code, 422)
        self.exists = False
        self.assertEqual(self.client.put(f"{BASE}/questions", json={"questions": ["a?"]}).status_code, 404)

    def test_a_service_that_is_down_stops_early_and_can_be_tried_again(self) -> None:
        self.failing = {"v2", "v3"}
        self.start()
        failed = self.finish()
        self.assertEqual((failed["state"], failed["problem"], len(self.calls)), ("failed", "failed", 2))
        self.failing = set()
        self.start()
        self.assertEqual(self.finish()["state"], "ready")

    def test_nothing_is_asked_while_the_gpu_is_on(self) -> None:
        self.gpu = True
        self.start()
        after = self.finish()
        self.assertEqual((after["state"], after["problem"], self.calls), ("failed", "gpu_mode", []))

    def test_it_waits_until_students_have_been_quiet(self) -> None:
        with patch.dict(os.environ, {"CLASSROOM_PREP_QUIET_SECONDS": "60"}):
            get_generation_queue().note_interactive_activity()
            self.start()
            time.sleep(0.05)
            holding = self.status()
            self.assertEqual((holding["state"], holding["waiting"], self.calls), ("running", True, []))
        self.assertEqual(self.finish()["state"], "ready")

    def test_a_student_who_asks_in_the_middle_goes_next(self) -> None:
        async def student() -> None:
            async with generation_slot("base"):
                self.order.append("student")

        self.start()
        while len(self.order) < 2:
            time.sleep(0.002)
        at = len(self.order)
        self.client.portal.call(student)
        self.assertLessEqual(self.order.index("student"), at + 1)
        self.assertEqual(self.finish()["state"], "ready")

    def test_giving_the_new_version_to_the_class_ends_the_check(self) -> None:
        self.start()
        while len(self.calls) < 2:
            time.sleep(0.002)
        self.registry = registry(v2=("ready", "offline"), v3=("ready", "online"))
        self.assertEqual(self.finish()["state"], "none")
        time.sleep(0.05)
        self.assertLess(len(self.calls), 12)

    def test_only_an_administrator_gets_in(self) -> None:
        student = Principal(participant=Participant(participant_id="p", course_id=COURSE, session_id="s"))
        # A student has no staff session at all, so they are asked to sign in.
        for who, refusal in ((staff("professor"), 403), (student, 401)):
            app.dependency_overrides[current_principal] = partial(lambda one: one, who)
            self.assertEqual(self.client.get(BASE).status_code, refusal)
            self.assertEqual(self.client.post(f"{BASE}/start").status_code, refusal)
            self.assertEqual(self.client.put(f"{BASE}/questions", json={"questions": ["a?"]}).status_code, refusal)

    def test_a_database_without_the_new_column_is_an_error_not_a_crash(self) -> None:
        with patch("app.answer_check.db_courses.get_check_questions", side_effect=psycopg.errors.UndefinedColumn("no column")):
            self.assertGreaterEqual(self.client.get(BASE).status_code, 500)


if __name__ == "__main__":
    unittest.main()
