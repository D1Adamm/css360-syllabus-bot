"""A trained model, from the training computer onto the class server.

The training job sends the adapter it just wrote over the worker API
(`training_queue_routes`), in pieces small enough for Nginx. This module keeps
the pieces, checks the finished files, and installs the version so the class
server can answer with it. Nothing here gives a version to the class: that
stays a person's decision on the Model page.

    receiving -> received -> installing -> installed
                     \\____________\\______> failed (with a reason)

- **Where.** `<root>/<course>/<version>/`, the directory the installer already
  uses. Pieces collect in `incoming/`; a checked file moves to `adapter/`.
  `delivery.json` beside them is the whole record, so a backend restart loses
  nothing and there is no table for it.
- **What is accepted.** Two file names, a size limit each, only for a finished
  run with a registered version, and never over a version that is installed.
  The weights must be a well-formed safetensors file, which holds numbers and
  no code, and every byte must match the digest the sender gave first.
- **Students first.** Installing waits for the same quiet period classroom
  preparation waits for, runs at the lowest priority on two threads, asks no
  model anything, and restarts nothing: the fine-tuned service reads its list
  of models again by itself.
- **The base model** comes from the registry record of the version, never from
  here, so another base model needs no change to this module.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import os
import shutil
import signal
import sys
import tempfile
import threading
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from starlette.concurrency import run_in_threadpool

from app import answer_check, db_models
from app.classroom_preparation import wait_until_quiet
from app.config import is_test_mode
from app.course_id import assert_valid_course_id
from app.db import db_connection
from app.finetuned_client import check_finetuned_service_health
from app.model_publication import servable_versions

# A child of the generation queue's logger, so INFO lines reach the journal.
logger = logging.getLogger("app.generation_queue.model_delivery")

REPO_ROOT = Path(__file__).resolve().parents[2]
ROOT_ENV_VAR = "MODEL_ARTIFACTS_ROOT"
RECORD_NAME = "delivery.json"
INSTALL_RECORD_NAME = "install-record.json"

CONFIG_NAME = "adapter_config.json"
WEIGHTS_NAME = "adapter_model.safetensors"
#: Every file a delivery consists of, and the most each may weigh.
FILE_LIMITS = {CONFIG_NAME: 64 * 1024, WEIGHTS_NAME: 1024**3}
#: Nginx refuses a request body over 11 MB on the class server.
MAX_PIECE_BYTES = 8 * 1024 * 1024
#: The files, the converted copy, Ollama's copy, and room for everything else.
SPACE_FACTOR = 3
SPACE_MARGIN_BYTES = 2 * 1024**3

RECEIVING, RECEIVED, INSTALLING = "receiving", "received", "installing"
INSTALLED, FAILED = "installed", "failed"

#: Why a delivery ended without an installed model. The Model page has the words.
DAMAGED, UNSUPPORTED, NO_SPACE = "damaged", "unsupported", "no_space"
NO_BASE_MODEL, INSTALL_FAILED, NOT_OFFERED = "no_base_model", "install_failed", "not_offered"

INSTALL_TIMEOUT_SECONDS = 30 * 60
OFFERED_TIMEOUT_SECONDS = 60.0
OFFERED_POLL_SECONDS = 2.0
#: Nothing heard for this long means nobody is sending. A piece takes seconds.
SILENT_SECONDS = 180.0


class DeliveryError(Exception):
    """A refusal. `code` tells the sender what to do about it."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass
class Job:
    """One install. `wait_until_quiet` reads `stopping` and writes `waiting`."""

    course_id: str
    version: str
    task: "asyncio.Task[None] | None" = None
    stopping: bool = False
    waiting: str | None = None


#: Guards the files and the record: two senders can overlap (the job itself and
#: somebody pasting the training line), and a piece must be written once.
_lock = threading.RLock()
_jobs: dict[tuple[str, str], Job] = {}
#: One conversion at a time, whatever finished training together.
_installing = asyncio.Lock()


def reset_for_tests() -> None:
    global _installing
    _jobs.clear()
    _installing = asyncio.Lock()


# --------------------------------------------------------------------------- #
# Files and the record
# --------------------------------------------------------------------------- #


def artifacts_root() -> Path:
    return Path(os.path.expanduser(os.getenv(ROOT_ENV_VAR, "").strip() or "~/model_artifacts"))


def _directory(course_id: str, version: str) -> Path:
    number = version[1:]
    if not (version.startswith("v") and number.isascii() and number.isdigit()):
        raise ValueError(f"Invalid model version: {version!r}")
    return artifacts_root() / assert_valid_course_id(course_id) / version


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return payload if isinstance(payload, dict) else None


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _write_record(directory: Path, record: dict[str, Any]) -> None:
    record["updatedAt"] = _now()
    directory.mkdir(parents=True, exist_ok=True)
    handle, name = tempfile.mkstemp(prefix=".delivery.", dir=directory)
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            json.dump(record, stream, indent=2, sort_keys=True)
        os.replace(name, directory / RECORD_NAME)
    except BaseException:
        Path(name).unlink(missing_ok=True)
        raise


def _set(directory: Path, **changes: Any) -> dict[str, Any]:
    with _lock:
        record = _read_json(directory / RECORD_NAME) or {}
        record.update(changes)
        _write_record(directory, record)
        return record


def _part(directory: Path, name: str) -> Path:
    return directory / "incoming" / f"{name}.part"


def _size(path: Path) -> int:
    try:
        return path.stat().st_size
    except OSError:
        return 0


def _held(directory: Path, name: str, state: str) -> int:
    return _size(_part(directory, name) if state == RECEIVING else directory / "adapter" / name)


def read(course_id: str, version: str) -> dict[str, Any] | None:
    """What is known about one version's delivery, or None when nothing arrived."""
    directory = _directory(course_id, version)
    with _lock:
        record = _read_json(directory / RECORD_NAME)
        if record is None:
            # Installed by hand, before this existed or after CPU training.
            return {"state": INSTALLED, "files": []} if (directory / INSTALL_RECORD_NAME).is_file() else None
        files = [
            {**file, "received": _held(directory, file["name"], record["state"])}
            for file in record.get("files") or []
        ]
    job = _jobs.get((course_id, version))
    return {**record, "files": files, "waiting": bool(job and job.waiting)}


def _complete(directory: Path, record: dict[str, Any]) -> bool:
    """Whether every checked file is in place, so installing needs nothing more."""
    files = record.get("files") or []
    return bool(files) and all(_size(directory / "adapter" / file["name"]) == file["size"] for file in files)


def can_retry(course_id: str, version: str) -> bool:
    directory = _directory(course_id, version)
    record = _read_json(directory / RECORD_NAME)
    return record is not None and record.get("state") in (FAILED, INSTALLED) and _complete(directory, record)


# --------------------------------------------------------------------------- #
# Receiving
# --------------------------------------------------------------------------- #


def _checked_files(files: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if sorted(file["name"] for file in files) != sorted(FILE_LIMITS):
        raise DeliveryError(UNSUPPORTED, f"A model is exactly these files: {', '.join(FILE_LIMITS)}.")
    for file in files:
        if not 0 < file["size"] <= FILE_LIMITS[file["name"]]:
            raise DeliveryError(UNSUPPORTED, f"{file['name']} is empty or larger than allowed.")
    return [{key: file[key] for key in ("name", "size", "sha256")} for file in files]


def begin(
    course_id: str, version: str, *, run_id: str, base_model: str, files: list[dict[str, Any]]
) -> dict[str, Any]:
    """Announce a delivery, or pick up one that stopped. Safe to repeat."""
    wanted = _checked_files(files)
    directory = _directory(course_id, version)
    with _lock:
        record = _read_json(directory / RECORD_NAME)
        state = record.get("state") if record else None
        if (directory / INSTALL_RECORD_NAME).is_file() or state in (RECEIVED, INSTALLING, INSTALLED):
            return read(course_id, version) or {}
        same = record is not None and record.get("files") == wanted
        if same and state == FAILED and _complete(directory, record):
            return read(course_id, version) or {}
        if not same or state != RECEIVING:
            shutil.rmtree(directory / "incoming", ignore_errors=True)
            total = sum(file["size"] for file in wanted)
            root = artifacts_root()
            root.mkdir(parents=True, exist_ok=True)
            if shutil.disk_usage(root).free < total * SPACE_FACTOR + SPACE_MARGIN_BYTES:
                _write_record(directory, _new(course_id, version, run_id, base_model, wanted, FAILED, NO_SPACE))
                raise DeliveryError(NO_SPACE, "The class server has too little free disk space for this model.")
            _write_record(directory, _new(course_id, version, run_id, base_model, wanted, RECEIVING, None))
            logger.info("model delivery: %s %s started (%d bytes, run %s)", course_id, version, total, run_id)
        return read(course_id, version) or {}


def _new(
    course_id: str, version: str, run_id: str, base_model: str,
    files: list[dict[str, Any]], state: str, reason: str | None,
) -> dict[str, Any]:
    return {
        "courseId": course_id, "version": version, "runId": run_id, "baseModel": base_model,
        "files": files, "state": state, "reason": reason, "startedAt": _now(),
    }


def write_piece(course_id: str, version: str, name: str, offset: int, body: bytes) -> int:
    """Keep one piece. Returns how much of the file is held, where the next one starts.

    A piece that does not start exactly there is not written: it is a repeat of
    one whose answer was lost, and the number returned puts the sender right.
    """
    directory = _directory(course_id, version)
    with _lock:
        record = _read_json(directory / RECORD_NAME)
        if record is None or record.get("state") != RECEIVING:
            raise DeliveryError("not_receiving", "No delivery is open for this version. Start it again.")
        file = next((file for file in record["files"] if file["name"] == name), None)
        if file is None:
            raise DeliveryError(UNSUPPORTED, "That file is not part of a model.")
        part = _part(directory, name)
        held = _size(part)
        if offset != held:
            return held
        if held + len(body) > file["size"]:
            raise DeliveryError(UNSUPPORTED, f"{name} is larger than announced.")
        part.parent.mkdir(parents=True, exist_ok=True)
        with part.open("ab") as stream:
            stream.write(body)
        # The time of the last piece is how the page tells "on its way" from "stopped".
        _write_record(directory, record)
        return held + len(body)


def _sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _check_weights(path: Path) -> None:
    """A safetensors file: an 8-byte length, a JSON header, and the numbers it lists."""
    size = path.stat().st_size
    with path.open("rb") as stream:
        length = int.from_bytes(stream.read(8), "little")
        if not 2 <= length <= min(size - 8, 100 * 1024 * 1024):
            raise ValueError("header length")
        header = json.loads(stream.read(length))
    if not isinstance(header, dict):
        raise ValueError("header")
    tensors = [value for name, value in header.items() if name != "__metadata__"]
    ends = [tensor["data_offsets"][1] for tensor in tensors]
    if not ends or max(ends) != size - 8 - length:
        raise ValueError("tensor sizes")


def _check_config(path: Path, base_model: str) -> None:
    config = json.loads(path.read_text(encoding="utf-8"))
    if str(config["peft_type"]).upper() != "LORA":
        raise ValueError("not a LoRA adapter")
    if config["base_model_name_or_path"] != base_model:
        raise ValueError(f"trained on {config['base_model_name_or_path']!r}, registered as {base_model!r}")


def finish(course_id: str, version: str) -> dict[str, Any]:
    """Check everything that arrived and put it in place. Safe to repeat."""
    directory = _directory(course_id, version)
    with _lock:
        record = _read_json(directory / RECORD_NAME)
        if record is None:
            raise DeliveryError("not_receiving", "No delivery is open for this version. Start it again.")
        if record["state"] != RECEIVING:
            return read(course_id, version) or {}
        parts = {file["name"]: _part(directory, file["name"]) for file in record["files"]}
        for file in record["files"]:
            if _size(parts[file["name"]]) != file["size"]:
                raise DeliveryError("incomplete", f"{file['name']} has not arrived completely.")

        reason = None
        if any(_sha256(parts[file["name"]]) != file["sha256"] for file in record["files"]):
            reason, why = DAMAGED, "The files do not match what was sent."
        else:
            try:
                _check_config(parts[CONFIG_NAME], record["baseModel"])
                _check_weights(parts[WEIGHTS_NAME])
            except (ValueError, KeyError, TypeError, IndexError, OSError) as exc:
                reason, why = UNSUPPORTED, f"This is not a model the class server can use ({exc})."
        if reason:
            shutil.rmtree(directory / "incoming", ignore_errors=True)
            _set(directory, state=FAILED, reason=reason)
            logger.warning("model delivery: %s %s refused: %s", course_id, version, why)
            raise DeliveryError(reason, why)

        (directory / "adapter").mkdir(exist_ok=True)
        for name, part in parts.items():
            os.replace(part, directory / "adapter" / name)
        shutil.rmtree(directory / "incoming", ignore_errors=True)
        _set(directory, state=RECEIVED, reason=None)
        logger.info("model delivery: %s %s arrived and checked", course_id, version)
        return read(course_id, version) or {}


# --------------------------------------------------------------------------- #
# Installing
# --------------------------------------------------------------------------- #


class InstallProblem(Exception):
    """An install that ended without a usable model. `reason` is for the page."""

    def __init__(self, reason: str, detail: str) -> None:
        super().__init__(detail)
        self.reason = reason


def model_tag(course_id: str, version: str) -> str:
    """The model's name in Ollama. The whole course id, which no other course has."""
    return f"{course_id}-{version}"


def base_snapshot(base_model: str) -> Path:
    """The base model's files on this server, which converting an adapter reads."""
    hub = Path(os.path.expanduser(os.getenv("HF_HUB_CACHE", "").strip() or "~/.cache/huggingface/hub"))
    folder = hub / f"models--{base_model.replace('/', '--')}"
    try:
        snapshot = folder / "snapshots" / (folder / "refs" / "main").read_text(encoding="utf-8").strip()
    except OSError as exc:
        raise InstallProblem(NO_BASE_MODEL, f"No local copy of {base_model} under {hub}.") from exc
    if not (snapshot / "config.json").exists():
        raise InstallProblem(NO_BASE_MODEL, f"The local copy of {base_model} is incomplete: {snapshot}")
    return snapshot


def _environment() -> dict[str, str]:
    """What the install commands need, and none of the backend's secrets."""
    kept = {
        name: os.environ[name]
        for name in ("HOME", "PATH", "USER", "LANG", "TMPDIR", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "AISWE_FINETUNED_ENV")
        if name in os.environ
    }
    # Two of the server's cores: students' answers need the others.
    return {**kept, "OMP_NUM_THREADS": "2", "MKL_NUM_THREADS": "2", "HF_HUB_OFFLINE": "1", "PYTHONUNBUFFERED": "1"}


async def _command(*arguments: str) -> None:
    """Run one install command to its end, at the lowest priority."""
    process = await asyncio.create_subprocess_exec(
        "nice", "-n", "19", *arguments,
        cwd=REPO_ROOT, env=_environment(), stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
        # Its own group, so stopping it also stops the converter it started.
        start_new_session=True,
    )
    try:
        output, _ = await asyncio.wait_for(process.communicate(), INSTALL_TIMEOUT_SECONDS)
    except (asyncio.CancelledError, TimeoutError) as exc:
        if process.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGKILL)
            await process.wait()
        if isinstance(exc, TimeoutError):
            raise InstallProblem(INSTALL_FAILED, "The installer did not finish in time.") from exc
        raise
    if process.returncode:
        text = output.decode("utf-8", errors="replace").strip()
        raise InstallProblem(INSTALL_FAILED, text[-2000:] or f"exit {process.returncode}")


async def _wait_until_offered(course_id: str, version: str) -> None:
    """The class server lists a version only when it can answer with it."""
    deadline = asyncio.get_running_loop().time() + OFFERED_TIMEOUT_SECONDS
    while True:
        try:
            offered = version in servable_versions(await check_finetuned_service_health(), course_id)
        except Exception as exc:  # noqa: BLE001 - down for a moment is the same as not yet
            logger.info("model delivery: the fine-tuned service did not answer (%s)", exc.__class__.__name__)
            offered = False
        if offered:
            return
        if asyncio.get_running_loop().time() >= deadline:
            raise InstallProblem(NOT_OFFERED, "Installed and mapped, but the fine-tuned service does not list it.")
        await asyncio.sleep(OFFERED_POLL_SECONDS)


async def _record(directory: Path, **changes: Any) -> None:
    # Off the event loop: the lock may be held while a large file is checked.
    await run_in_threadpool(_set, directory, **changes)


async def _install(job: Job) -> None:
    course_id, version = job.course_id, job.version
    directory = _directory(course_id, version)
    record = _read_json(directory / RECORD_NAME) or {}
    done = _read_json(directory / INSTALL_RECORD_NAME)
    if done is None:
        base_model = str(record.get("baseModel") or "")
        snapshot = await run_in_threadpool(base_snapshot, base_model)
        await wait_until_quiet(job)
        await _record(directory, state=INSTALLING, reason=None)
        await _command(
            sys.executable, "scripts/install_finetuned_adapter.py",
            "--course", course_id, "--version", version, "--tag", model_tag(course_id, version),
            "--artifacts-root", str(artifacts_root()), "--adapter", str(directory / "adapter"),
            "--base-model-id", base_model, "--base-model-path", str(snapshot),
            "--ollama-base", os.getenv("OLLAMA_MODEL", "").strip() or "llama3.2:3b",
            # No install record, so whatever is there is half of an earlier try.
            "--replace",
        )
        done = _read_json(directory / INSTALL_RECORD_NAME) or {}
    else:
        await _record(directory, state=INSTALLING, reason=None)
    await _command(
        str(REPO_ROOT / "scripts" / "aiswe_finetuned.sh"), "set-mapping",
        course_id, version, str(done.get("ollamaTag") or model_tag(course_id, version)),
    )
    await _wait_until_offered(course_id, version)


async def _run(job: Job) -> None:
    directory = _directory(job.course_id, job.version)
    try:
        async with _installing:
            await _install(job)
        await _record(directory, state=INSTALLED, reason=None)
        logger.info("model delivery: %s %s installed", job.course_id, job.version)
        # Its first real answers, beside those of the version in class.
        answer_check.start(job.course_id)
    except InstallProblem as exc:
        logger.warning("model delivery: %s %s not installed (%s): %s", job.course_id, job.version, exc.reason, exc)
        await _record(directory, state=FAILED, reason=exc.reason)
    except Exception:  # noqa: BLE001 - always ends in a state the page can show
        logger.exception("model delivery: installing %s %s failed", job.course_id, job.version)
        await _record(directory, state=FAILED, reason=INSTALL_FAILED)
    finally:
        _jobs.pop((job.course_id, job.version), None)


async def start_install(course_id: str, version: str) -> None:
    """Install a version whose files are in place. Does nothing while that is under way."""
    key = (course_id, version)
    if key in _jobs:
        return
    job = _jobs[key] = Job(course_id, version)
    try:
        await _record(_directory(course_id, version), state=RECEIVED, reason=None)
    except BaseException:
        _jobs.pop(key, None)
        raise
    job.task = asyncio.create_task(_run(job))


async def carry_on(course_id: str, version: str) -> dict[str, Any]:
    """After the sender's step: install if everything is here. Returns the state then."""
    delivery = await run_in_threadpool(read, course_id, version) or {}
    if delivery["state"] in (RECEIVED, INSTALLING) or (
        delivery["state"] == FAILED and await run_in_threadpool(can_retry, course_id, version)
    ):
        await start_install(course_id, version)
        delivery = await run_in_threadpool(read, course_id, version) or {}
    return delivery


async def resume() -> None:
    """After a restart, carry on with the installs that had not finished."""
    if is_test_mode():
        return
    for path in sorted(artifacts_root().glob(f"*/v*/{RECORD_NAME}")):
        record = _read_json(path) or {}
        if record.get("state") in (RECEIVED, INSTALLING):
            try:
                await start_install(record["courseId"], record["version"])
            except Exception:  # noqa: BLE001 - one bad folder must not stop the site from starting
                logger.exception("model delivery: could not resume %s", path)


async def shutdown() -> None:
    """Stop installing. The record keeps its state, so `resume` starts it again."""
    tasks = [job.task for job in _jobs.values() if job.task is not None]
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


# --------------------------------------------------------------------------- #
# For the Model page
# --------------------------------------------------------------------------- #


def _age_seconds(moment: Any) -> float:
    try:
        then = datetime.fromisoformat(str(moment).replace("Z", "+00:00"))
    except ValueError:
        return float("inf")
    if then.tzinfo is None:
        then = then.replace(tzinfo=timezone.utc)
    return (datetime.now(timezone.utc) - then).total_seconds()


def _status(course_id: str) -> dict[str, Any]:
    with db_connection() as connection:
        registry = db_models.get_model_registry(connection, course_id)
    _current, version = answer_check.versions_to_compare(registry)
    answer: dict[str, Any] = {
        "courseId": course_id, "version": version, "state": "none", "reason": None,
        "waiting": False, "canRetry": False, "received": 0, "total": 0,
    }
    if version is None:
        return answer
    delivery = read(course_id, version)
    if delivery is None:
        # Between the job's report and its first piece there is nothing to see yet.
        created = registry["versions"][version].get("createdAt")
        return {**answer, "state": "expected" if _age_seconds(created) < SILENT_SECONDS else "missing"}
    files = delivery["files"]
    state = delivery["state"]
    if state == RECEIVING and _age_seconds(delivery.get("updatedAt")) >= SILENT_SECONDS:
        state = "stopped"
    return {
        **answer,
        "state": state,
        "reason": delivery.get("reason") if state == FAILED else None,
        "waiting": bool(delivery.get("waiting")),
        "canRetry": can_retry(course_id, version),
        "received": sum(file["received"] for file in files),
        "total": sum(file["size"] for file in files),
    }


async def status(course_id: str) -> dict[str, Any]:
    """Where the newest version is on its way to the class server. Reads only.

    `none`: no version waits to be given to the class. `expected`: trained a
    moment ago, nothing here yet. `missing`: nothing came. `stopped`: part of it
    came. The rest are the states of the delivery itself.
    """
    return await run_in_threadpool(_status, course_id)
