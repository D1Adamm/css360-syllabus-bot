"""Automatic classroom preparation and the instant-questions list.

The run itself is `classroom_preparation`'s and is covered there; this is what
decides when it starts on its own, which questions it adds, and what the
Compare page is told is instant.
"""

from __future__ import annotations

import os
import unittest
from datetime import datetime
from typing import Any
from unittest.mock import patch

from app import classroom_autoprepare as auto
from app import classroom_preparation as prep
from app import db_classroom_questions
from app.classroom_preparation_routes import instant_questions_from_plan

from tests.test_classroom_preparation import COURSE, OTHER, PreparationTestCase


def item(seed_id: str, question: str, *, review: str = "approved", selected: bool = False, eligible: bool = True) -> dict[str, Any]:
    return {"seedId": seed_id, "question": question, "reviewStatus": review, "selected": selected, "eligible": eligible}


class HoursTests(unittest.TestCase):
    def test_parse(self) -> None:
        self.assertEqual(auto.parse_hours("22-6"), (22, 6))
        self.assertEqual(auto.parse_hours("1-5"), (1, 5))
        self.assertEqual(auto.parse_hours(""), auto.DEFAULT_HOURS)
        self.assertEqual(auto.parse_hours("night"), auto.DEFAULT_HOURS)
        self.assertEqual(auto.parse_hours("25-3"), auto.DEFAULT_HOURS)

    def test_window_wraps_past_midnight(self) -> None:
        hours = (22, 6)
        self.assertTrue(auto.in_hours(22, hours))
        self.assertTrue(auto.in_hours(0, hours))
        self.assertTrue(auto.in_hours(5, hours))
        self.assertFalse(auto.in_hours(6, hours))
        self.assertFalse(auto.in_hours(13, hours))
        self.assertTrue(auto.in_hours(2, (1, 5)))
        self.assertFalse(auto.in_hours(5, (1, 5)))
        self.assertTrue(auto.in_hours(13, (0, 0)))


class ChooseTests(unittest.TestCase):
    def test_only_approved_eligible_unselected_in_listing_order(self) -> None:
        listing = [
            item("a", "Q newest"),
            item("b", "Q draft", review="generated"),
            item("c", "Q rejected", eligible=False),
            item("d", "Q already", selected=True),
            item("e", "Q older"),
        ]
        self.assertEqual(auto.choose_automatic(listing, 50), ["a", "e"])

    def test_the_cap_counts_what_is_already_selected(self) -> None:
        listing = [item("s1", "Staff pick", selected=True, review="generated")] + [
            item(f"q{i}", f"Question {i}") for i in range(10)
        ]
        self.assertEqual(auto.choose_automatic(listing, 4), ["q0", "q1", "q2"])
        self.assertEqual(auto.choose_automatic(listing, 1), [])

    def test_the_same_wording_counts_once(self) -> None:
        listing = [item("a", "When is the exam?"), item("b", "when is the exam"), item("c", "Other?")]
        self.assertEqual(auto.choose_automatic(listing, 50), ["a", "c"])


class CheckTests(PreparationTestCase):
    def setUp(self) -> None:
        super().setUp()
        auto.reset_for_tests()
        self.addCleanup(auto.reset_for_tests)
        self.hour = 23
        # The course starts with nothing selected: two approved questions, one draft.
        self.cache.seeds[COURSE] = []
        self.cache.selection[COURSE] = []
        self.cache.add_question(COURSE, "When is the final exam?", review_status="approved")
        self.cache.add_question(COURSE, "Draft question?", review_status="generated")
        self.cache.add_question(COURSE, "What is the late policy?", review_status="approved")
        self.cache.seeds[OTHER] = []
        self.cache.selection[OTHER] = []

        def list_questions(_conn: Any, course_id: str) -> list[dict[str, Any]]:
            return self.cache._questions(course_id)[0]

        def add(_conn: Any, course_id: str, seed_ids: Any, now: Any = None) -> int:
            chosen = [s for s in seed_ids if s not in self.cache.selection.setdefault(course_id, [])]
            self.cache.selection[course_id].extend(chosen)
            return len(chosen)

        class Conn:
            def __enter__(self) -> object:
                return object()

            def __exit__(self, *_exc: Any) -> None:
                return None

        for target, new in (
            ("app.classroom_autoprepare.db_connection", lambda **_kw: Conn()),
            ("app.classroom_autoprepare.db_classroom_questions.list_course_ids", lambda _conn: [COURSE, OTHER]),
            ("app.classroom_autoprepare.db_classroom_questions.list_course_questions", list_questions),
            ("app.classroom_autoprepare.db_classroom_questions.add_to_selection", add),
        ):
            patcher = patch(target, new=new)
            patcher.start()
            self.addCleanup(patcher.stop)

    async def check(self) -> str:
        return await auto.check_once(now=lambda: datetime(2026, 12, 14, self.hour, 0))

    async def test_at_night_approved_questions_are_selected_and_prepared(self) -> None:
        self.assertEqual(await self.check(), "started")
        status = await self.finish()
        self.assertEqual(status["state"], "ready")
        self.assertEqual(status["counts"]["selectedQuestions"], 2)
        self.assertEqual(status["counts"]["readyAnswers"], 8)
        prepared = {q for _c, q in self.pipes.finished}
        self.assertEqual(prepared, {"When is the final exam?", "What is the late policy?"})
        # Nothing left: the next check starts nothing.
        auto.reset_for_tests()
        self.assertEqual(await self.check(), "idle")

    async def test_nothing_starts_during_the_day(self) -> None:
        self.hour = 13
        self.assertEqual(await self.check(), "outside_hours")
        self.assertIsNone(prep.active_run())
        self.assertEqual(self.cache.selection[COURSE], [])

    async def test_an_automatic_run_is_stopped_when_the_hours_end(self) -> None:
        self.pipes.hang.add("base")
        self.assertEqual(await self.check(), "started")
        self.hour = 7
        self.assertEqual(await self.check(), "stopped")
        run = prep.active_run()
        self.assertTrue(run is None or run.stopping)

    async def test_a_staff_run_is_never_stopped_or_disturbed(self) -> None:
        self.cache.selection[COURSE] = ["s1"]
        self.pipes.hang.add("base")
        await prep.start(COURSE, started_by="3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e")
        self.assertEqual(await self.check(), "busy")
        self.hour = 7
        self.assertEqual(await self.check(), "outside_hours")
        self.assertFalse(prep.active_run().stopping)

    async def test_off_when_the_cache_is_off_or_switched_off(self) -> None:
        with patch.dict(os.environ, {"CLASSROOM_AUTO_PREPARE": "false"}):
            self.assertEqual(await self.check(), "off")
        with patch.dict(os.environ, {"ANSWER_CACHE_ENABLED": ""}):
            self.assertEqual(await self.check(), "off")
        self.assertIsNone(prep.active_run())

    async def test_a_course_that_did_not_finish_is_not_retried_within_the_hour(self) -> None:
        self.pipes.hang.add("base")
        self.assertEqual(await self.check(), "started")
        run = prep.active_run()
        run.task.cancel()
        await self.finish()
        self.assertEqual(await self.check(), "idle")


class InstantQuestionTests(PreparationTestCase):
    async def test_only_approved_fully_prepared_questions(self) -> None:
        self.cache.seeds[COURSE] = []
        self.cache.selection[COURSE] = []
        self.cache.add_question(COURSE, "Approved one?", review_status="approved", selected=True)
        self.cache.add_question(COURSE, "Draft one?", review_status="generated", selected=True)
        before = await prep.build_plan(COURSE)
        self.assertEqual(instant_questions_from_plan(before), [])
        await prep.start(COURSE)
        await self.finish()
        after = await prep.build_plan(COURSE)
        self.assertEqual(instant_questions_from_plan(after), ["Approved one?"])


class AddToSelectionTests(unittest.TestCase):
    def test_inserts_with_no_selected_by_and_counts_rows(self) -> None:
        executed: list[tuple[str, tuple[Any, ...]]] = []

        class Cursor:
            rowcount = 1

            def __enter__(self) -> "Cursor":
                return self

            def __exit__(self, *_exc: Any) -> None:
                return None

            def execute(self, sql: str, params: tuple[Any, ...]) -> None:
                executed.append((sql, params))

        class Conn:
            def cursor(self) -> Cursor:
                return Cursor()

        added = db_classroom_questions.add_to_selection(Conn(), COURSE, ["a", "b"])
        self.assertEqual(added, 2)
        self.assertEqual([params[2] for _sql, params in executed], ["a", "b"])
        self.assertTrue(all("NULL" in sql and "ON CONFLICT" in sql for sql, _ in executed))
