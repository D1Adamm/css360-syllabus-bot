"""A trained model from the training computer: received, checked, installed."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import sys
import time
import unittest
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from functools import partial
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any, Iterator
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app import model_delivery as delivery
from app.main import app

REPO_ROOT = Path(__file__).resolve().parents[2]
for folder in ("scripts/lib", "training"):
    if str(REPO_ROOT / folder) not in sys.path:
        sys.path.append(str(REPO_ROOT / folder))

import model_sender  # noqa: E402
import report_training_result as reporter  # noqa: E402
import training_queue  # noqa: E402
import training_state  # noqa: E402

COURSE = "css360d-fall-2026-q0ne"
RUN = "run-20261228t064701z-1cf650"
QUEUE = f"/api/training-queue/courses/{COURSE}/runs/{RUN}/model"
PAGE = f"/api/courses/{COURSE}/model-delivery"
WORKER = {"X-Training-Worker-Token": "test-worker-token"}
BASE_MODEL = "some-lab/Some-Model-7B"


def weights(numbers: int = 5000) -> bytes:
    header = json.dumps({
        "__metadata__": {"format": "pt"},
        "lora_A": {"dtype": "F32", "shape": [numbers], "data_offsets": [0, numbers * 4]},
    }).encode()
    return len(header).to_bytes(8, "little") + header + bytes(numbers * 4)


def config(**changes: Any) -> bytes:
    return json.dumps({"peft_type": "LORA", "base_model_name_or_path": BASE_MODEL, "r": 16, **changes}).encode()


def announce(files: dict[str, bytes]) -> dict[str, Any]:
    return {"files": [
        {"name": name, "size": len(body), "sha256": hashlib.sha256(body).hexdigest()} for name, body in files.items()
    ]}


class DeliveryCase(unittest.TestCase):
    def setUp(self) -> None:
        delivery.reset_for_tests()
        self.addCleanup(delivery.reset_for_tests)
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.folder = self.root / COURSE / "v3"
        self.files = {"adapter_config.json": config(), "adapter_model.safetensors": weights()}
        self.version: dict[str, Any] | None = {
            "version": "v3", "status": "ready", "baseModel": BASE_MODEL, "deployment": "offline",
            "createdAt": datetime.now(timezone.utc).isoformat(),
        }
        self.run_exists = True
        self.commands: list[tuple[str, ...]] = []
        self.offered = ["v2", "v3"]
        self.broken: str | None = None
        snapshot = self.root / "hub" / "models--some-lab--Some-Model-7B"
        (snapshot / "refs").mkdir(parents=True)
        (snapshot / "refs" / "main").write_text("abc")
        (snapshot / "snapshots" / "abc").mkdir(parents=True)
        (snapshot / "snapshots" / "abc" / "config.json").write_text("{}")

        @contextmanager
        def connection(**_kwargs: Any) -> Iterator[object]:
            yield object()

        async def command(*arguments: str) -> None:
            self.commands.append(arguments)
            if self.broken and self.broken in " ".join(arguments):
                raise delivery.InstallProblem(delivery.INSTALL_FAILED, "exit 1")
            if "scripts/install_finetuned_adapter.py" in arguments:
                tag = arguments[arguments.index("--tag") + 1]
                (self.folder / "install-record.json").write_text(json.dumps({"ollamaTag": tag}))

        async def health() -> dict[str, Any]:
            return {"status": "ok", "courses": [{"courseId": COURSE, "versions": self.offered}]}

        def registry(_connection: Any, _course: str) -> dict[str, Any]:
            versions = {"v2": {"status": "ready", "deployment": "online"}}
            return {"versions": {**versions, **({"v3": self.version} if self.version else {})}}

        self.quiet = AsyncMock(return_value=True)
        self.checked = patch.object(delivery.answer_check, "start").start()
        for target, value in {
            "app.training_queue_routes.db_connection": connection,
            "app.training_queue_routes.db_training_runs.get_training_run":
                lambda _c, course, run: {"runId": run} if self.run_exists and course == COURSE else None,
            "app.training_queue_routes.db_models.find_model_version_for_run": lambda *_a: self.version,
            "app.model_delivery.db_connection": connection,
            "app.model_delivery.db_models.get_model_registry": registry,
            "app.model_delivery.wait_until_quiet": self.quiet,
            "app.model_delivery.check_finetuned_service_health": health,
            "app.model_delivery._command": command,
            "app.model_delivery.OFFERED_TIMEOUT_SECONDS": 0.0,
        }.items():
            patch(target, value).start()
        patch.dict(os.environ, {
            "TRAINING_WORKER_TOKEN": "test-worker-token", "MODEL_ARTIFACTS_ROOT": str(self.root),
            "HF_HUB_CACHE": str(self.root / "hub"), "OLLAMA_MODEL": "some-model:7b",
        }).start()
        self.addCleanup(patch.stopall)
        context = TestClient(app, headers=WORKER)
        self.client = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)

    def begin(self, files: dict[str, bytes] | None = None):
        return self.client.post(QUEUE, json=announce(files or self.files))

    def piece(self, name: str, offset: int, body: bytes):
        return self.client.put(f"{QUEUE}/files/{name}", params={"offset": offset}, content=body)

    def send(self) -> Any:
        self.assertEqual(self.begin().status_code, 200)
        for name, body in self.files.items():
            for offset in range(0, len(body), 9000):
                answer = self.piece(name, offset, body[offset:offset + 9000])
                self.assertEqual(answer.status_code, 200, answer.text)
        return self.client.post(f"{QUEUE}/finish")

    def page(self) -> dict[str, Any]:
        return self.client.get(PAGE).json()

    def settle(self, *states: str) -> dict[str, Any]:
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            now = self.page()
            if now["state"] in states:
                return now
            time.sleep(0.01)
        raise AssertionError(f"still {now}")


class Receiving(DeliveryCase):
    def test_a_model_arrives_is_installed_and_gets_its_first_answers(self) -> None:
        self.assertEqual(self.page()["state"], "expected")
        answer = self.send()
        self.assertEqual(answer.status_code, 200, answer.text)
        self.assertEqual(self.settle("installed")["reason"], None)
        for name, body in self.files.items():
            self.assertEqual((self.folder / "adapter" / name).read_bytes(), body)
        self.assertFalse((self.folder / "incoming").exists())
        install, mapping = self.commands
        tag = f"{COURSE}-v3"
        for flag, value in {
            "--course": COURSE, "--version": "v3", "--tag": tag, "--base-model-id": BASE_MODEL,
            "--base-model-path": str(self.root / "hub/models--some-lab--Some-Model-7B/snapshots/abc"),
            "--ollama-base": "some-model:7b", "--adapter": str(self.folder / "adapter"),
        }.items():
            self.assertEqual(install[install.index(flag) + 1], value)
        # Making it answer here would push the class's own models out of memory.
        self.assertNotIn("--smoke", install)
        self.assertEqual(mapping[-4:], ("set-mapping", COURSE, "v3", tag))
        self.quiet.assert_awaited()
        self.checked.assert_called_once_with(COURSE)

    def test_it_goes_on_where_it_stopped(self) -> None:
        name, body = "adapter_model.safetensors", self.files["adapter_model.safetensors"]
        self.begin()
        self.assertEqual(self.piece(name, 0, body[:9000]).json(), {"received": 9000})
        # The same piece again, and one that skips ahead, are not written.
        self.assertEqual(self.piece(name, 0, body[:9000]).json(), {"received": 9000})
        self.assertEqual(self.piece(name, 12000, body[12000:]).json(), {"received": 9000})
        held = {file["name"]: file["received"] for file in self.begin().json()["files"]}
        self.assertEqual(held[name], 9000)
        now = self.page()
        self.assertEqual((now["state"], now["received"]), ("receiving", 9000))
        self.assertEqual(now["total"], sum(map(len, self.files.values())))
        self.piece(name, 9000, body[9000:])
        self.piece("adapter_config.json", 0, self.files["adapter_config.json"])
        self.assertEqual(self.client.post(f"{QUEUE}/finish").status_code, 200)
        self.settle("installed")

    def test_other_files_start_over(self) -> None:
        self.begin()
        self.piece("adapter_config.json", 0, b"{")
        self.files["adapter_config.json"] = config(r=8)
        self.assertEqual([file["received"] for file in self.begin().json()["files"]], [0, 0])

    def test_sending_it_again_changes_nothing(self) -> None:
        self.send()
        self.settle("installed")
        self.files["adapter_model.safetensors"] = weights(10)
        self.assertEqual(self.begin().json()["state"], "installed")
        self.assertEqual(self.piece("adapter_config.json", 0, b"{").status_code, 409)
        self.assertEqual(self.client.post(f"{QUEUE}/finish").json()["state"], "installed")
        self.assertEqual(len(self.commands), 2)

    def test_a_version_installed_by_hand_is_left_alone(self) -> None:
        self.folder.mkdir(parents=True)
        (self.folder / "install-record.json").write_text("{}")
        self.assertEqual(self.begin().json()["state"], "installed")
        self.assertFalse((self.folder / "delivery.json").exists())
        self.assertEqual(self.commands, [])

    def test_it_must_be_finished_and_unharmed(self) -> None:
        self.begin()
        self.assertEqual(self.client.post(f"{QUEUE}/finish").status_code, 409)
        body = self.files["adapter_model.safetensors"]
        self.piece("adapter_config.json", 0, self.files["adapter_config.json"])
        self.piece("adapter_model.safetensors", 0, body[:-1] + b"x")
        answer = self.client.post(f"{QUEUE}/finish")
        self.assertEqual((answer.status_code, answer.json()["detail"]["code"]), (409, "model_delivery_interrupted"))
        now = self.page()
        self.assertEqual((now["state"], now["reason"], now["canRetry"]), ("failed", "damaged", False))
        self.assertEqual(self.send().status_code, 200)
        self.settle("installed")

    def test_only_a_model_the_server_can_use(self) -> None:
        broken = {
            "not numbers": {"adapter_model.safetensors": b"\x80\x04 a pickle, which can hold code"},
            "cut off": {"adapter_model.safetensors": weights()[:-40]},
            "another base model": {"adapter_config.json": config(base_model_name_or_path="other/Model")},
            "not an adapter": {"adapter_config.json": b"[]"},
        }
        good = dict(self.files)
        for name, files in broken.items():
            with self.subTest(name):
                self.files = {**good, **files}
                answer = self.send()
                self.assertEqual((answer.status_code, answer.json()["detail"]["code"]), (422, "model_refused"))
                self.assertEqual(self.page()["reason"], "unsupported")
        self.assertEqual(self.commands, [])

    def test_names_and_sizes_are_limited(self) -> None:
        for files in (
            {"adapter_config.json": b"{}"},
            {**self.files, "extra.py": b"x"},
            {**self.files, "adapter_config.json": b"x" * (64 * 1024 + 1)},
            {**self.files, "adapter_config.json": b""},
        ):
            self.assertEqual(self.begin(files).status_code, 422)
        self.assertFalse(self.folder.exists())
        self.begin()
        self.assertEqual(self.piece("..%2F..%2Fevil", 0, b"x").status_code, 404)
        self.assertEqual(self.piece("evil.py", 0, b"x").status_code, 422)
        self.assertEqual(self.piece("adapter_config.json", 0, b"x" * 5000).status_code, 422)
        with patch.object(delivery, "MAX_PIECE_BYTES", 100):
            self.assertEqual(self.piece("adapter_config.json", 0, b"x" * 101).status_code, 413)

    def test_a_full_disk_is_said_and_can_be_tried_again(self) -> None:
        with patch.object(delivery, "SPACE_MARGIN_BYTES", 10**18):
            answer = self.begin()
        self.assertEqual((answer.status_code, answer.json()["detail"]["code"]), (507, "model_delivery_interrupted"))
        self.assertEqual(self.page()["reason"], "no_space")
        self.assertEqual(self.begin().json()["state"], "receiving")

    def test_only_for_a_finished_run_of_this_course(self) -> None:
        other = self.client.post(QUEUE.replace(COURSE, "css-350-spring-2026-n3h9"), json=announce(self.files))
        self.assertEqual(other.status_code, 404)
        for version in (None, {**(self.version or {}), "status": "failed"}):
            self.version = version
            answer = self.begin()
            self.assertEqual((answer.status_code, answer.json()["detail"]["code"]), (409, "model_not_registered"))
        self.run_exists = False
        self.assertEqual(self.begin().status_code, 404)
        self.assertEqual(self.client.post(QUEUE, json=announce(self.files), headers={"X-Training-Worker-Token": "no"}).status_code, 401)


class Installing(DeliveryCase):
    def test_a_failure_says_why_and_can_be_tried_again(self) -> None:
        self.broken = "install_finetuned_adapter.py"
        self.send()
        now = self.settle("failed")
        self.assertEqual((now["reason"], now["canRetry"]), ("install_failed", True))
        self.checked.assert_not_called()
        self.broken = None
        self.assertIn(self.client.post(f"{PAGE}/retry").json()["state"], ("received", "installing", "installed"))
        self.settle("installed")
        self.checked.assert_called_once_with(COURSE)

    def test_pasting_the_line_again_also_tries_again(self) -> None:
        self.broken = "set-mapping"
        self.send()
        self.settle("failed")
        self.broken = None
        self.assertNotEqual(self.begin().json()["state"], "receiving")
        self.settle("installed")
        # Converted once; the second time only the connecting was left.
        self.assertEqual(sum("--adapter" in command for command in self.commands), 1)

    def test_the_server_must_offer_it(self) -> None:
        self.offered = ["v2"]
        self.send()
        self.assertEqual(self.settle("failed")["reason"], "not_offered")

    def test_a_base_model_the_server_does_not_have(self) -> None:
        (self.root / "hub/models--some-lab--Some-Model-7B/refs/main").unlink()
        self.send()
        self.assertEqual(self.settle("failed")["reason"], "no_base_model")
        self.assertEqual(self.commands, [])

    def test_students_go_first(self) -> None:
        async def busy(job: Any) -> bool:
            job.waiting = "quiet"
            while busy.on:
                await asyncio.sleep(0.01)
            job.waiting = None
            return True
        busy.on = True
        with patch("app.model_delivery.wait_until_quiet", busy):
            self.send()
            deadline = time.monotonic() + 5
            while not self.page()["waiting"] and time.monotonic() < deadline:
                time.sleep(0.01)
            now = self.page()
            self.assertEqual((now["state"], now["waiting"], self.commands), ("received", True, []))
            busy.on = False
            self.settle("installed")

    def test_a_restart_carries_on(self) -> None:
        self.broken = "install_finetuned_adapter.py"
        self.send()
        self.settle("failed")
        self.broken = None

        async def restart() -> None:
            await delivery.resume()
            await asyncio.gather(*(job.task for job in delivery._jobs.values()))

        for state in ("receiving", "failed"):
            delivery._set(self.folder, state=state)
            with patch.object(delivery, "is_test_mode", lambda: False):
                asyncio.run(restart())
            self.assertEqual(delivery.read(COURSE, "v3")["state"], state)
        delivery._set(self.folder, state="installing")
        delivery.reset_for_tests()
        with patch.object(delivery, "is_test_mode", lambda: False):
            asyncio.run(restart())
        self.assertEqual(delivery.read(COURSE, "v3")["state"], "installed")


class FromTheTrainingComputer(DeliveryCase):
    """The real sender against the real routes, over a line that breaks."""

    def setUp(self) -> None:
        super().setUp()
        self.cluster = self.root / "cluster"
        self.adapter = self.cluster / "output" / "adapter"
        self.adapter.mkdir(parents=True)
        for name, body in self.files.items():
            (self.adapter / name).write_bytes(body)
        self.breaks: list[int] = []
        self.requests: list[tuple[str, int]] = []
        self.waits: list[float] = []

        def transport(method: str, url: str, body: bytes | None, headers: dict[str, str]):
            self.requests.append((method, len(body or b"")))
            if len(self.requests) in self.breaks:
                raise training_queue.TrainingQueueError("the connection broke")
            answer = self.client.request(method, url, content=body, headers=headers)
            return training_queue.HttpResponse(answer.status_code, dict(answer.headers), answer.text)

        self.queue = training_queue.build_queue(
            transport=transport, base_url="http://testserver", worker_token="test-worker-token"
        )
        patch.object(model_sender, "PIECE_BYTES", 5000).start()

    def send_all(self) -> str:
        return model_sender.send_model(
            self.queue, course_id=COURSE, run_id=RUN, adapter_dir=self.adapter,
            repo_root=self.cluster, sleep=self.waits.append,
        )

    def queued(self) -> list[dict[str, Any]]:
        return training_state.list_pending_callbacks(self.cluster)

    def test_a_broken_line_goes_on_where_it_stopped(self) -> None:
        model_sender.queue_model(self.cluster, course_id=COURSE, run_id=RUN, adapter_dir=self.adapter)
        self.breaks = [4, 6]
        self.assertIn(self.send_all(), ("received", "installing", "installed"))
        self.settle("installed")
        self.assertEqual((self.folder / "adapter/adapter_model.safetensors").read_bytes(), self.files["adapter_model.safetensors"])
        self.assertEqual(self.waits, list(model_sender.RETRY_WAITS))
        self.assertEqual(self.queued(), [])
        # No piece was taken twice: the two that broke never arrived.
        sent = sum(size for method, size in self.requests if method == "PUT")
        self.assertLessEqual(sent, sum(map(len, self.files.values())) + 2 * 5000)
        self.requests.clear()
        self.assertEqual(self.send_all(), "installed")
        self.assertEqual(len(self.requests), 1)

    def test_what_did_not_get_through_goes_with_the_next_line(self) -> None:
        model_sender.queue_model(self.cluster, course_id=COURSE, run_id=RUN, adapter_dir=self.adapter)
        self.breaks = [3, 5, 7]
        with self.assertRaises(training_queue.TrainingQueueError):
            self.send_all()
        self.assertEqual(len(self.queued()), 1)
        self.assertEqual(reporter.flush_pending(self.cluster, self.queue)["delivered"], 1)
        self.settle("installed")
        self.assertEqual(self.queued(), [])

    def test_the_report_has_to_land_first(self) -> None:
        model_sender.queue_model(self.cluster, course_id=COURSE, run_id=RUN, adapter_dir=self.adapter)
        training_state.queue_pending_callback(
            self.cluster, run_id=RUN, course_id=COURSE, kind="completed", payload={"outcome": "succeeded"}
        )
        entry = next(item for item in self.queued() if item["kind"] == "model")
        self.assertEqual(reporter.deliver_model(self.queue, entry, self.cluster), "failed")
        self.assertEqual(self.requests, [])

    def test_a_version_that_is_not_registered_waits_without_a_new_try(self) -> None:
        self.version = None
        with self.assertRaises(training_queue.BackendRefusal):
            self.send_all()
        self.assertEqual(self.waits, [])

    def test_what_can_never_arrive_is_dropped(self) -> None:
        def nothing_there() -> None:
            (self.adapter / "adapter_config.json").unlink()

        def not_wanted() -> None:
            (self.adapter / "adapter_config.json").write_text("[]")

        def no_such_run() -> None:
            self.run_exists = False

        for prepare in (not_wanted, no_such_run, nothing_there):
            with self.subTest(prepare.__name__):
                prepare()
                model_sender.queue_model(self.cluster, course_id=COURSE, run_id=RUN, adapter_dir=self.adapter)
                with self.assertRaises(model_sender.ModelNotWanted):
                    self.send_all()
                self.assertEqual(self.queued(), [])

    def test_the_finished_job_reports_and_then_sends(self) -> None:
        steps: list[str] = []

        def record(_queue: Any, _course: str, _run: str, payload: dict[str, Any]) -> dict[str, Any]:
            steps.append(payload["outcome"])
            return {"runState": "succeeded", "registered": True, "version": "v3"}

        arguments = ["--course-id", COURSE, "--run-id", RUN, "--output-dir", str(self.adapter.parent)]
        with (
            patch.object(reporter, "REPO_ROOT", self.cluster),
            patch.object(reporter, "report_completion", partial(reporter.report_completion, repo_root=self.cluster, queue=self.queue)),
            patch.object(reporter, "build_queue", lambda: self.queue),
            patch.object(reporter, "load_env_file"),
            patch.object(training_queue.TrainingQueue, "record_completion", record),
        ):
            self.assertEqual(reporter.main([*arguments, "--no-register"]), 0)
            self.assertEqual((steps, self.requests), (["succeeded"], []))
            self.assertEqual(reporter.main([*arguments, "--outcome", "failed"]), 0)
            self.assertEqual((steps, self.requests), (["succeeded", "failed"], []))
            self.assertEqual(reporter.main(arguments), 0)
        self.settle("installed")
        self.assertEqual(self.queued(), [])


class Page(DeliveryCase):
    def test_nothing_waits_to_be_given(self) -> None:
        self.version = None
        self.assertEqual(self.page()["state"], "none")
        self.assertEqual(self.client.post(f"{PAGE}/retry").json()["state"], "none")

    def test_nothing_came_or_it_stopped_halfway(self) -> None:
        long_ago = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
        self.version["createdAt"] = long_ago
        self.assertEqual(self.page()["state"], "missing")
        self.begin()
        self.assertEqual(self.page()["state"], "receiving")
        record = json.loads((self.folder / "delivery.json").read_text())
        (self.folder / "delivery.json").write_text(json.dumps({**record, "updatedAt": long_ago}))
        self.assertEqual(self.page()["state"], "stopped")


class Commands(unittest.TestCase):
    """The real way a command runs: low priority, no secrets, its own ending."""

    def test_no_secret_reaches_the_installer(self) -> None:
        with TemporaryDirectory() as folder, patch.dict(os.environ, {
            "DATABASE_URL": "secret", "TRAINING_WORKER_TOKEN": "secret"
        }):
            out = Path(folder) / "env"
            asyncio.run(delivery._command("sh", "-c", f"env > '{out}'; ps -o nice= -p $$ >> '{out}'"))
            text = out.read_text()
        self.assertNotIn("secret", text)
        self.assertIn("PATH=", text)
        self.assertGreaterEqual(int(text.split()[-1]), 19)

    def test_a_failing_command_keeps_what_it_said(self) -> None:
        with self.assertRaises(delivery.InstallProblem) as caught:
            asyncio.run(delivery._command("sh", "-c", "echo out of luck >&2; exit 3"))
        self.assertIn("out of luck", str(caught.exception))

    def test_a_command_that_never_ends_is_stopped_with_what_it_started(self) -> None:
        with TemporaryDirectory() as folder, patch.object(delivery, "INSTALL_TIMEOUT_SECONDS", 0.3):
            late = Path(folder) / "late"
            with self.assertRaises(delivery.InstallProblem):
                asyncio.run(delivery._command("sh", "-c", f"(sleep 1; touch '{late}') & wait"))
            time.sleep(1.2)
            self.assertFalse(late.exists())
