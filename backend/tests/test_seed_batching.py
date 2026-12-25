"""Phase 6 batching helpers (unused by live starter path) and sequential-path guard."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from app.seed_generation import (
    SEED_GENERATION_MODEL,
    VALIDATION_PROMPT_MARKER,
    generate_starter_seeds_for_course,
)
from app.seed_prevalidation import prevalidate_candidate
from app.storage import LocalCourseArtifactStorage


def _fact(fact_id: str, statement: str, chunk_id: str = "chunk-001") -> dict:
    return {
        "factId": fact_id,
        "statement": statement,
        "importance": "high",
        "importanceScore": 0.9,
        "studentAskLikelihood": 0.9,
        "complexity": 1,
        "usefulnessScore": 0.85,
        "sourceChunkIds": [chunk_id],
        "evidenceQuote": statement,
        "kind": "policy",
        "scope": "course_wide",
        "seriesKey": None,
    }


def _passing_components(**overrides) -> dict:
    base = {
        "grounded": 0.9,
        "correct": 0.91,
        "clear": 0.82,
        "useful": 0.84,
        "naturalStudentWording": 0.83,
        "categoryCorrect": 0.88,
        "notTrivialOrTemporary": 0.8,
        "unsupportedClaims": [],
        "reason": "Grounded and useful.",
    }
    base.update(overrides)
    return base


class Phase6StarterIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self._temp_dir = tempfile.TemporaryDirectory()
        self.storage = LocalCourseArtifactStorage(Path(self._temp_dir.name))
        self.course_id = "css-360-batch-test"
        chunks = []
        facts = []
        for index in range(1, 8):
            chunk_id = f"chunk-{index:03d}"
            text = (
                f"Course policy {index}: students may request clarification on "
                f"assignment {index} within one week. " + ("x" * 40)
            )
            chunks.append(
                {
                    "chunkId": chunk_id,
                    "id": chunk_id,
                    "text": text,
                    "order": index,
                    "sectionPath": ["Policies", f"Item {index}"],
                }
            )
            facts.append(
                _fact(
                    f"fact-{index:02d}",
                    f"Students may request clarification on assignment {index} "
                    "within one week.",
                    chunk_id=chunk_id,
                )
            )
        self.storage.save_index(
            self.course_id,
            {"courseId": self.course_id, "chunks": chunks},
        )
        self.facts = facts

        async def _fake_inventory(**kwargs):
            return {
                "courseId": self.course_id,
                "facts": self.facts,
                "factCount": len(self.facts),
                "cached": True,
                "model": SEED_GENERATION_MODEL,
                "stats": {},
            }

        self._inventory_patch = patch(
            "app.seed_generation.load_or_build_fact_inventory",
            new=AsyncMock(side_effect=_fake_inventory),
        )
        self._inventory_patch.start()
        self._embed_patch = patch(
            "app.seed_generation.embed_ollama_texts",
            new=AsyncMock(side_effect=self._orthogonal_embed),
        )
        self._embed_patch.start()

    @staticmethod
    async def _orthogonal_embed(texts, *, model=None):
        dim = max(16, len(texts) + 8)
        embeddings: list[list[float]] = []
        for text in texts:
            vector = [0.0] * dim
            bucket = sum(ord(ch) for ch in str(text)) % dim
            vector[bucket] = 1.0
            vector[(bucket + len(str(text)) + 1) % dim] = 0.5
            embeddings.append(vector)
        return {"embeddings": embeddings, "model": model or "test-embed"}

    async def asyncTearDown(self) -> None:
        self._inventory_patch.stop()
        self._embed_patch.stop()
        self._temp_dir.cleanup()

    async def test_live_starter_uses_sequential_not_batching(self) -> None:
        calls = {"gen": 0, "val": 0}

        async def _fake(prompt: str, **kwargs: object) -> dict[str, str]:
            if VALIDATION_PROMPT_MARKER in prompt:
                calls["val"] += 1
                # Live path must use single-candidate validation prompts.
                self.assertLessEqual(prompt.count("### Candidate id:"), 0)
                return {
                    "answer": json.dumps(_passing_components()),
                    "model": SEED_GENERATION_MODEL,
                }
            calls["gen"] += 1
            # Live path must use single-fact generation prompts.
            self.assertNotIn("multiple syllabus facts", prompt.lower())
            import re

            fact_ids = re.findall(r"Fact id:\s*(\S+)", prompt)
            if not fact_ids:
                fact_ids = ["fact-01"]
            seeds = [
                {
                    "factId": fact_id,
                    "question": f"What is the clarification window for {fact_id}?",
                    "answer": (
                        "Students may request clarification within one week."
                    ),
                    "category": "Policies",
                    "questionType": "direct",
                    "sourceChunkIds": ["chunk-001"],
                }
                for fact_id in fact_ids
            ]
            return {
                "answer": json.dumps({"seeds": seeds}),
                "model": SEED_GENERATION_MODEL,
            }

        with patch(
            "app.seed_generation.generate_starter_ollama_completion",
            new=AsyncMock(side_effect=_fake),
        ):
            result = await generate_starter_seeds_for_course(
                course_id=self.course_id,
                target_count=5,
                storage=self.storage,
            )

        progress = result["progress"]
        self.assertEqual(progress["finalCount"], 5)
        self.assertEqual(progress["factInventoryCached"], True)
        self.assertEqual(progress["factExtractionCalls"], 0)
        self.assertEqual(progress["generationBatchCalls"], 0)
        self.assertEqual(progress["validationBatchCalls"], 0)
        self.assertEqual(progress["maxGenerationBatchSize"], 0)
        self.assertEqual(progress["maxValidationBatchSize"], 0)
        self.assertEqual(progress["candidatesAccepted"], 5)
        self.assertEqual(calls["gen"], progress["generationCalls"])
        self.assertEqual(calls["val"], progress["validationCalls"])
        self.assertGreaterEqual(progress["validationCalls"], 1)
        self.assertGreaterEqual(progress["candidatesValidated"], 5)
        for seed in result["seeds"]:
            self.assertTrue(seed.get("factId"))
            self.assertTrue(seed.get("evidenceQuote"))
            self.assertTrue(seed.get("validation"))

    async def test_prevalidation_still_blocks_before_llm(self) -> None:
        rejection = prevalidate_candidate(
            candidate={
                "question": "Must I use the extension?",
                "answer": "Students must use one 48-hour extension.",
                "category": "Late work",
                "questionType": "direct",
                "sourceChunkIds": ["chunk-001"],
            },
            fact=_fact(
                "fact-01",
                "Students may use one 48-hour extension per quarter.",
            ),
            source_text="Students may use one 48-hour extension per quarter.",
        )
        self.assertIsNotNone(rejection)

if __name__ == "__main__":
    unittest.main()
