"""Tests for the Base Model instruction prompt: general knowledge, no syllabus."""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.main import app
from app.ollama import build_base_model_prompt, generate_base_model_response

SYLLABUS_CLAIM_QUESTION = (
    "Based only on the syllabus, explain the late policy and the extension rules."
)


class BaseModelPromptTests(unittest.TestCase):
    def test_prompt_says_no_syllabus_was_given_and_asks_for_general_knowledge(self) -> None:
        prompt = build_base_model_prompt("What is the late policy?")

        self.assertIn("You have not been given the syllabus or any course document", prompt)
        self.assertIn("answer from general knowledge", prompt)

    def test_prompt_asks_for_a_best_guess_instead_of_a_refusal(self) -> None:
        prompt = build_base_model_prompt("What is the late policy?")

        self.assertIn("give your best guess instead of declining", prompt)
        self.assertIn("Do not say that you lack the syllabus, cannot answer", prompt)
        # The earlier wording, which made Base decline nearly every question.
        self.assertNotIn("cannot answer reliably", prompt)
        self.assertNotIn("Do not invent course policies", prompt)

    def test_prompt_forbids_claiming_syllabus_access(self) -> None:
        """Also when the question itself says a syllabus was provided."""
        prompt = build_base_model_prompt(SYLLABUS_CLAIM_QUESTION)

        self.assertIn("Do not claim to have read the syllabus or any course document", prompt)

    def test_student_question_is_preserved_verbatim(self) -> None:
        prompt = build_base_model_prompt(f"  {SYLLABUS_CLAIM_QUESTION}  ")

        self.assertIn(SYLLABUS_CLAIM_QUESTION, prompt)

    def test_prompt_adds_no_syllabus_content(self) -> None:
        """Base Model must stay an ungrounded baseline: no retrieved context."""
        prompt = build_base_model_prompt(SYLLABUS_CLAIM_QUESTION).lower()

        self.assertNotIn("syllabus context:", prompt)
        self.assertNotIn("[section:", prompt)
        self.assertNotIn("source sections:", prompt)
        self.assertNotIn("syllabus excerpts:", prompt)


class BaseModelGenerationTests(unittest.IsolatedAsyncioTestCase):
    async def test_generation_sends_the_instruction_prompt(self) -> None:
        completion = AsyncMock(
            return_value={"answer": "Usually a small deduction per day.", "model": "llama3.2:3b"}
        )
        with patch("app.ollama.generate_ollama_chat", new=completion):
            result = await generate_base_model_response(SYLLABUS_CLAIM_QUESTION)

        sent_prompt = completion.await_args.args[0]
        self.assertIn("answer from general knowledge", sent_prompt)
        self.assertIn(SYLLABUS_CLAIM_QUESTION, sent_prompt)
        self.assertEqual(result["response_type"], "base")


class BaseModelEndpointTests(unittest.TestCase):
    def setUp(self) -> None:
        self._ollama_patch = patch(
            "app.ollama.generate_ollama_chat",
            new=AsyncMock(
                return_value={
                    "answer": "Usually a small deduction per day.",
                    "model": "llama3.2:3b",
                }
            ),
        )
        self.completion = self._ollama_patch.start()
        self.client = TestClient(app)

    def tearDown(self) -> None:
        self._ollama_patch.stop()

    def test_endpoint_wraps_question_with_the_base_instructions(self) -> None:
        response = self.client.post(
            "/api/base-model/generate",
            json={
                "courseId": "css-430-summer-2026-ibce",
                "question": SYLLABUS_CLAIM_QUESTION,
            },
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["responseType"], "base")

        sent_prompt = self.completion.await_args.args[0]
        self.assertIn("answer from general knowledge", sent_prompt)
        self.assertIn("best guess instead of declining", sent_prompt)
        self.assertIn(SYLLABUS_CLAIM_QUESTION, sent_prompt)


if __name__ == "__main__":
    unittest.main()
