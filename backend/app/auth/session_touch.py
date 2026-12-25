"""Recording that a session is still in use, without making a request wait.

Every authenticated request reads its session; once every `TOUCH_INTERVAL` it
also has to move the session's `last_seen_at` forward (the staff idle timeout
is measured from it). Doing that inside the request made an ordinary read a
write: the request's transaction then had to wait for its commit to reach the
disk, and every other request from the same browser that arrived in the same
moment queued behind it on the same row. On a host whose disk stalls, that
turned a page load into tens of seconds and a session check into a timeout.

Here the request only notes the touch. One background thread writes the
pending touches, a batch at a time, each guarded so it can only move
`last_seen_at` forward. Requests never wait for it, and touches for the same
session coalesce while a write is slow, so a stalled disk costs one pending
entry per session, not one blocked request per page load.

What this changes: `last_seen_at` lands a moment after the request instead of
with it. The idle timeout is hours and the touch interval minutes, so a
moment's delay cannot expire a session that is in use. If the process stops
with touches pending they are lost, and the next request after the restart
notes them again; `last_seen_at` is an activity mark, not a record anything
depends on to the second.

Under test (`is_test_mode`) the touch is written in the request's own
connection, as before, so route tests see it at once; the background path is
tested directly (`tests/test_session_touch.py`).
"""

from __future__ import annotations

import logging
import threading
from datetime import datetime
from typing import Any, Callable

from app.config import is_test_mode

logger = logging.getLogger(__name__)

#: kind -> {id: newest time to record}
Pending = dict[str, dict[str, datetime]]
Writer = Callable[[Pending], None]

SESSION = "session"
PARTICIPANT = "participant"


def _write_with_database(pending: Pending) -> None:
    from app import db_participants, db_sessions
    from app.db import db_connection

    with db_connection() as connection:
        for session_id, moment in pending.get(SESSION, {}).items():
            db_sessions.touch_session(connection, session_id, moment)
        for participant_id, moment in pending.get(PARTICIPANT, {}).items():
            db_participants.touch_participant(connection, participant_id, moment)


class SessionToucher:
    """Coalesces touches and writes them on one background thread."""

    def __init__(self, writer: Writer | None = None) -> None:
        self._writer = writer or _write_with_database
        self._lock = threading.Lock()
        self._pending: Pending = {SESSION: {}, PARTICIPANT: {}}
        self._wake = threading.Event()
        self._idle = threading.Event()
        self._idle.set()
        self._thread: threading.Thread | None = None
        self.batches_written = 0

    def note(self, kind: str, item_id: str, moment: datetime) -> None:
        with self._lock:
            bucket = self._pending[kind]
            previous = bucket.get(item_id)
            if previous is None or moment > previous:
                bucket[item_id] = moment
            self._idle.clear()
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._run, name="session-touch", daemon=True)
                self._thread.start()
        self._wake.set()

    def pending_count(self) -> int:
        with self._lock:
            return sum(len(bucket) for bucket in self._pending.values())

    def _take(self) -> Pending:
        with self._lock:
            taken = self._pending
            self._pending = {SESSION: {}, PARTICIPANT: {}}
            return taken

    def _run(self) -> None:
        while True:
            self._wake.wait()
            self._wake.clear()
            batch = self._take()
            if any(batch.values()):
                try:
                    self._writer(batch)
                    self.batches_written += 1
                except Exception:  # noqa: BLE001 - never fatal: the next request notes it again
                    logger.warning("session touch: could not record session activity", exc_info=True)
            with self._lock:
                if not any(self._pending.values()):
                    self._idle.set()

    def wait_idle(self, timeout: float = 5.0) -> bool:
        """Block until nothing is pending or being written (tests, shutdown)."""
        return self._idle.wait(timeout)


_toucher = SessionToucher()


def touch(conn: Any, *, sessions: dict[str, datetime] | None = None, participants: dict[str, datetime] | None = None) -> None:
    """Record activity for these sessions and participants.

    `conn` is the request's connection; it is used only under test, where the
    write stays inline.
    """
    sessions = sessions or {}
    participants = participants or {}
    if is_test_mode():
        from app import db_participants, db_sessions

        for session_id, moment in sessions.items():
            db_sessions.touch_session(conn, session_id, moment)
        for participant_id, moment in participants.items():
            db_participants.touch_participant(conn, participant_id, moment)
        return
    for session_id, moment in sessions.items():
        _toucher.note(SESSION, session_id, moment)
    for participant_id, moment in participants.items():
        _toucher.note(PARTICIPANT, participant_id, moment)


def flush(timeout: float = 5.0) -> bool:
    """Wait for pending touches to be written (backend shutdown)."""
    return _toucher.wait_idle(timeout)
