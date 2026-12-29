"""Send a trained adapter from the training computer to the class server.

Standard library only, Python 3.9 compatible: this runs at the end of the
training job on a compute node, and on a login node when a send that failed is
picked up again by `run_training_queue.sh`.

The server says how much of each file it holds, so a send that broke goes on
where it stopped, and sending a model the server already has costs one request.
The pending entry (`training_state`, kind `model`) is written before anything
is sent and removed only when the server has everything, or has refused these
files for good.
"""

from __future__ import annotations

import hashlib
import time
from pathlib import Path
from typing import Any, Callable, Dict, List

from training_queue import BackendRefusal, TrainingQueue, TrainingQueueError
from training_state import clear_pending_callback, queue_pending_callback

FILE_NAMES = ("adapter_config.json", "adapter_model.safetensors")
KIND = "model"
#: Smaller than the server allows, so a slow line still finishes a piece in time.
PIECE_BYTES = 4 * 1024 * 1024
#: Seconds before each new try. Short, because the job holds a GPU meanwhile.
RETRY_WAITS = (3, 10)


class ModelNotWanted(Exception):
    """No later try can end differently, so the entry is dropped."""


def queue_model(repo_root: Path, *, course_id: str, run_id: str, adapter_dir: Path) -> None:
    """Note that this model has to be sent. Before the first try, like every report."""
    queue_pending_callback(
        repo_root, run_id=run_id, course_id=course_id, kind=KIND, payload={"adapterDir": str(adapter_dir)}
    )


def _describe(adapter_dir: Path) -> List[Dict[str, Any]]:
    files = []
    for name in FILE_NAMES:
        digest = hashlib.sha256()
        size = 0
        try:
            with (adapter_dir / name).open("rb") as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(block)
                    size += len(block)
        except FileNotFoundError as exc:
            raise ModelNotWanted("{0} is no longer in {1}".format(name, adapter_dir)) from exc
        except OSError as exc:
            raise TrainingQueueError("Could not read {0}: {1}".format(name, exc)) from exc
        files.append({"name": name, "size": size, "sha256": digest.hexdigest()})
    return files


def _send_once(
    queue: TrainingQueue, course_id: str, run_id: str, adapter_dir: Path, files: List[Dict[str, Any]]
) -> str:
    delivery = queue.begin_model_delivery(course_id, run_id, files)
    if delivery["state"] != "receiving":
        return str(delivery["state"])
    held = {item["name"]: int(item["received"]) for item in delivery["files"]}
    piece_bytes = min(PIECE_BYTES, int(delivery.get("maxPieceBytes") or PIECE_BYTES))
    for item in files:
        name, size = item["name"], item["size"]
        offset = held.get(name, 0)
        with (adapter_dir / name).open("rb") as stream:
            while offset < size:
                stream.seek(offset)
                received = queue.send_model_piece(course_id, run_id, name, offset, stream.read(piece_bytes))
                if received <= offset:
                    raise TrainingQueueError("The class server did not keep a piece of {0}.".format(name))
                offset = received
    return str(queue.finish_model_delivery(course_id, run_id)["state"])


def send_model(
    queue: TrainingQueue,
    *,
    course_id: str,
    run_id: str,
    adapter_dir: Path,
    repo_root: Path,
    sleep: Callable[[float], None] = time.sleep,
) -> str:
    """Send one model and clear its entry. Returns the state the server reports.

    Raises `TrainingQueueError` when it did not get through, with the entry
    kept, and `ModelNotWanted` when it never will, with the entry dropped.
    """
    try:
        files = _describe(adapter_dir)
        for wait in RETRY_WAITS + (None,):
            try:
                state = _send_once(queue, course_id, run_id, adapter_dir, files)
                break
            except BackendRefusal as exc:
                gone = exc.status == 404 and "Training run" in str(exc)
                if exc.code == "model_refused" or gone:
                    raise ModelNotWanted(str(exc)) from exc
                if exc.code == "model_not_registered" or exc.status in (404, 507) or wait is None:
                    raise
            except TrainingQueueError:
                if wait is None:
                    raise
            sleep(wait)
    except ModelNotWanted:
        clear_pending_callback(repo_root, run_id, KIND)
        raise
    clear_pending_callback(repo_root, run_id, KIND)
    return state
