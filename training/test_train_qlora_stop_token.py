"""The end of every answer must be a training target.

Until 2026-12-27 the trainer padded with `<|eot_id|>`. TRL 0.13 (the cluster
pins) takes every padding id out of the loss, so adapters trained on Tillicum
learned the answers but never that an answer ends, and kept talking until the
output cap. The last class runs the real TRL trainer on a tiny random model;
it is skipped where torch and TRL are not installed.
"""

from __future__ import annotations

import importlib.util
import tempfile
import unittest

import train_qlora

END_ID = 3
PAD_ID = 4


class _Tokenizer:
    eos_token = "<|eot_id|>"

    def __init__(self, pad_token=None, knows_pad=True) -> None:
        self.pad_token = pad_token
        self.knows_pad = knows_pad

    def encode(self, text, add_special_tokens=True):
        if text == train_qlora.PAD_TOKEN:
            return [PAD_ID] if self.knows_pad else [5, 5, 5]
        return [END_ID] if text == self.eos_token else [5]


class PaddingTokenTests(unittest.TestCase):
    def test_a_missing_padding_token_is_llama3s_own(self) -> None:
        tokenizer = _Tokenizer()
        self.assertEqual(train_qlora.set_padding_token(tokenizer), "<|finetune_right_pad_id|>")
        self.assertEqual(tokenizer.pad_token, "<|finetune_right_pad_id|>")

    def test_padding_with_an_end_token_is_replaced(self) -> None:
        for shortcut in ("<|eot_id|>", "<|end_of_text|>"):
            self.assertEqual(
                train_qlora.set_padding_token(_Tokenizer(shortcut)), train_qlora.PAD_TOKEN
            )

    def test_a_padding_token_of_its_own_is_kept(self) -> None:
        self.assertEqual(train_qlora.set_padding_token(_Tokenizer("<pad>")), "<pad>")

    def test_a_tokenizer_without_one_is_refused_not_extended(self) -> None:
        with self.assertRaises(train_qlora.TrainingDataError):
            train_qlora.set_padding_token(_Tokenizer(knows_pad=False))


class AnswerEndGuardTests(unittest.TestCase):
    ROWS = [{"text": "dropped", "input_ids": [1, 5, END_ID]}] * 3

    def _check(self, labels):
        def collate(features):
            self.assertEqual(set(features[0]), {"input_ids"})
            return {"labels": [labels]}

        return train_qlora.assert_answers_end_in_loss(
            collate, self.ROWS, end_of_turn_id=END_ID, split="train"
        )

    def test_a_label_on_the_end_of_turn_token_passes(self) -> None:
        self.assertEqual(self._check([-100, 5, END_ID]), 3)
        self.assertEqual(self._check([-100, 5, END_ID, -100]), 3)

    def test_a_masked_end_or_a_wholly_masked_answer_is_refused(self) -> None:
        for labels in ([-100, 5, -100], [-100, -100, -100]):
            with self.assertRaises(train_qlora.TrainingDataError) as ctx:
                self._check(labels)
            self.assertIn("3 of 3 train record(s)", str(ctx.exception))


@unittest.skipUnless(
    all(importlib.util.find_spec(name) for name in ("torch", "transformers", "trl")),
    "needs the training environment (torch, transformers, trl)",
)
class RealTrainerTests(unittest.TestCase):
    """What the installed TRL release really puts in the loss."""

    RECORDS = [
        {"instruction": "When is the final exam?", "response": "Week 11."},
        {"instruction": "Is there extra credit?", "response": "No."},
    ]

    def _trainer(self, *, pad_with_end_of_turn: bool):
        from datasets import Dataset
        from tokenizers import Tokenizer, models, pre_tokenizers, processors, trainers
        from transformers import LlamaConfig, LlamaForCausalLM, PreTrainedTokenizerFast
        from trl import SFTConfig, SFTTrainer

        specials = [*train_qlora.REQUIRED_SPECIAL_TOKENS, train_qlora.PAD_TOKEN]
        raw = Tokenizer(models.BPE())
        raw.pre_tokenizer = pre_tokenizers.ByteLevel(add_prefix_space=False)
        raw.train_from_iterator(
            [train_qlora.render_training_text(r["instruction"], r["response"]) for r in self.RECORDS],
            trainers.BpeTrainer(
                vocab_size=300,
                special_tokens=specials,
                initial_alphabet=pre_tokenizers.ByteLevel.alphabet(),
                show_progress=False,
            ),
        )
        raw.post_processor = processors.TemplateProcessing(
            single=f"{specials[0]} $A", special_tokens=[(specials[0], 0)]
        )
        tokenizer = PreTrainedTokenizerFast(
            tokenizer_object=raw, bos_token=specials[0], eos_token="<|eot_id|>"
        )
        if pad_with_end_of_turn:
            tokenizer.pad_token = tokenizer.eos_token
        else:
            train_qlora.set_padding_token(tokenizer)
        model = LlamaForCausalLM(
            LlamaConfig(
                vocab_size=len(tokenizer), hidden_size=16, intermediate_size=16,
                num_hidden_layers=1, num_attention_heads=2, num_key_value_heads=2,
            )
        )
        strategy = train_qlora.resolve_completion_only_strategy(SFTConfig)
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        config = train_qlora.build_sft_config(
            SFTConfig,
            {
                "output_dir": directory.name, "max_steps": 1, "report_to": [],
                "max_seq_length": 256, "packing": False, "use_cpu": True,
                "bf16": False, "fp16": False,
                **train_qlora.completion_only_config(strategy),
            },
            total_optimizer_steps=1,
        )
        rows = [train_qlora.training_row(tokenizer, r, strategy=strategy) for r in self.RECORDS]
        extra = (
            {"data_collator": train_qlora.build_completion_only_collator(tokenizer)}
            if strategy == "collator"
            else {}
        )
        trainer = SFTTrainer(
            model=model, args=config, train_dataset=Dataset.from_list(rows),
            processing_class=tokenizer, **extra,
        )
        return trainer, tokenizer, strategy

    def _check(self, trainer, tokenizer):
        end = tokenizer.encode("<|eot_id|>", add_special_tokens=False)[0]
        return train_qlora.assert_answers_end_in_loss(
            trainer.data_collator, trainer.train_dataset, end_of_turn_id=end, split="train"
        )

    def test_the_end_of_every_answer_is_trained(self) -> None:
        trainer, tokenizer, _ = self._trainer(pad_with_end_of_turn=False)
        self.assertEqual(self._check(trainer, tokenizer), 2)

    def test_the_guard_catches_the_old_padding_on_the_cluster_release(self) -> None:
        trainer, tokenizer, strategy = self._trainer(pad_with_end_of_turn=True)
        if strategy != "collator":
            self.skipTest("this TRL release keeps padding and end-of-turn labels apart")
        with self.assertRaises(train_qlora.TrainingDataError):
            self._check(trainer, tokenizer)


if __name__ == "__main__":
    unittest.main()
