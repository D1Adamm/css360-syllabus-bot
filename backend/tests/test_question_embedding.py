"""A question's embedding is worked out once, however many answers need it."""

from __future__ import annotations

import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from app import rag


class QuestionEmbeddingTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        rag.reset_question_embeddings()
        self.addCleanup(rag.reset_question_embeddings)

    async def test_two_requests_for_one_question_embed_it_once(self) -> None:
        with patch("app.rag.get_embedding", new=AsyncMock(return_value=[1.0, 2.0])) as embed:
            first, second = await asyncio.gather(
                rag.get_question_embedding("When is the exam?"),
                rag.get_question_embedding("When is the exam?"),
            )
            again = await rag.get_question_embedding("When is the exam?")
        self.assertEqual((first, second, again), ([1.0, 2.0],) * 3)
        self.assertEqual(embed.await_count, 1)

    async def test_a_failure_is_not_kept(self) -> None:
        with patch("app.rag.get_embedding", new=AsyncMock(side_effect=[RuntimeError("down"), [3.0]])):
            with self.assertRaises(RuntimeError):
                await rag.get_question_embedding("Q?")
            self.assertEqual(await rag.get_question_embedding("Q?"), [3.0])

    async def test_only_so_many_are_kept(self) -> None:
        with patch("app.rag.get_embedding", new=AsyncMock(return_value=[1.0])), patch(
            "app.rag.QUESTION_EMBEDDINGS_KEPT", 2
        ):
            for question in "abc":
                await rag.get_question_embedding(question)
        self.assertEqual([key[1] for key in rag._question_embeddings], ["b", "c"])
