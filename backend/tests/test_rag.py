import unittest

from app.grounded_generation import build_grounded_prompt as build_rag_prompt


class RagLatePolicyTests(unittest.TestCase):
    def test_build_rag_prompt_requires_exact_numeric_preservation(self) -> None:
        prompt = build_rag_prompt(
            "What is the late policy for bot project tasks?",
            [
                {
                    "section": "Late Policy",
                    "text": (
                        "With respect to Bot Project Tasks 1-6, you may choose one 48-hour "
                        "extension per quarter."
                    ),
                }
            ],
        )

        self.assertIn("Copy numbers, dates, times, percentages, ranges, task numbers, and deadlines", prompt)
        self.assertIn("Bot Project Tasks 1-6", prompt)
        self.assertIn("Do not round, widen, narrow, renumber, or reorder them.", prompt)

class RagPromptScopeTests(unittest.TestCase):
    """`build_rag_prompt` is `grounded_generation.build_grounded_prompt`.

    The detailed wording is pinned in `test_grounded_generation.py` and
    `test_rag_quality_pass.py`; here, the scope guarantees this file always
    held, restated for the shared template.
    """

    def test_build_rag_prompt_requires_section_scope_fidelity(self) -> None:
        prompt = build_rag_prompt(
            "How long is class, and how do I book office hours?",
            [
                {"section": "Class format and structure", "text": "Each session runs 120 minutes."},
                {"section": "Office Hours", "text": "Book at least 24 hours in advance."},
            ],
        )
        self.assertIn("Keep each rule attached to the assignment, session, or situation it is stated for", prompt)
        self.assertIn("Do not extend a rule to other situations or merge consequences", prompt)
        self.assertIn("[Section: Class format and structure]", prompt)
        self.assertIn("[Section: Office Hours]", prompt)

    def test_build_rag_prompt_keeps_separate_conditions_separate(self) -> None:
        prompt = build_rag_prompt(
            "What happens if I miss class?",
            [{"section": "Your Presence in Class", "text": "Two separate rules apply."}],
        )
        self.assertIn("keep separate conditions separate", prompt)
        self.assertIn("unless the excerpts do", prompt)

    def test_build_rag_prompt_forbids_internal_label_references(self) -> None:
        prompt = build_rag_prompt(
            "When is the reflection due?",
            [{"section": "Reflection", "text": "Sunday, December 14, 11:59 p.m."}],
        )
        self.assertIn("Do not mention excerpts, sections, context, retrieval, or AI", prompt)
        self.assertIn("Write two to five sentences of natural prose addressed to the student", prompt)
        self.assertIn("[Section: Reflection]", prompt)

if __name__ == "__main__":
    unittest.main()
