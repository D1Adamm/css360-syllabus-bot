"""Session activity is recorded without making the request wait for a commit.

On the VM a commit could take seconds while the disk stalled. The touch used to
happen inside the request, so a page load waited on it and every concurrent
request from the same browser queued behind it on the same row.
"""

from __future__ import annotations

import threading
import time
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from app.auth import session_touch
from app.auth.session_touch import PARTICIPANT, SESSION, SessionToucher

NOW = datetime(2026, 12, 6, 12, 0, tzinfo=timezone.utc)


class BackgroundTouchTests(unittest.TestCase):
    def test_noting_a_touch_returns_while_the_write_is_still_stuck(self) -> None:
        release = threading.Event()
        written: list[dict] = []

        def stuck_writer(batch):
            release.wait(5)
            written.append(batch)

        toucher = SessionToucher(stuck_writer)
        started = time.perf_counter()
        for _ in range(50):
            toucher.note(SESSION, "sess-1", NOW)
        self.assertLess(time.perf_counter() - started, 0.5)
        release.set()
        self.assertTrue(toucher.wait_idle())
        self.assertTrue(written)

    def test_touches_for_one_session_coalesce_while_a_write_is_slow(self) -> None:
        release = threading.Event()
        batches: list[dict] = []

        def slow_writer(batch):
            batches.append({kind: dict(items) for kind, items in batch.items()})
            release.wait(5)

        toucher = SessionToucher(slow_writer)
        toucher.note(SESSION, "sess-1", NOW)
        deadline = time.monotonic() + 2
        while not batches and time.monotonic() < deadline:
            time.sleep(0.001)
        # While the first write is stuck, a burst of requests adds one entry per session.
        for minute in range(1, 40):
            toucher.note(SESSION, "sess-1", NOW + timedelta(minutes=minute))
            toucher.note(PARTICIPANT, "part-1", NOW + timedelta(minutes=minute))
        self.assertEqual(toucher.pending_count(), 2)
        release.set()
        self.assertTrue(toucher.wait_idle())
        self.assertEqual(len(batches), 2)
        # The newest moment wins.
        self.assertEqual(batches[1][SESSION]["sess-1"], NOW + timedelta(minutes=39))

    def test_a_failed_write_is_logged_and_the_thread_keeps_working(self) -> None:
        calls: list[dict] = []

        def writer(batch):
            calls.append(batch)
            if len(calls) == 1:
                raise RuntimeError("database down")

        toucher = SessionToucher(writer)
        with self.assertLogs("app.auth.session_touch", "WARNING"):
            toucher.note(SESSION, "sess-1", NOW)
            self.assertTrue(toucher.wait_idle())
        toucher.note(SESSION, "sess-1", NOW)
        self.assertTrue(toucher.wait_idle())
        self.assertEqual(len(calls), 2)

    def test_outside_tests_a_request_only_notes_the_touch(self) -> None:
        toucher = SessionToucher(lambda batch: None)
        with patch("app.auth.session_touch.is_test_mode", return_value=False), \
                patch("app.auth.session_touch._toucher", toucher), \
                patch("app.db_sessions.touch_session") as inline:
            session_touch.touch(object(), sessions={"sess-1": NOW}, participants={"part-1": NOW})
            self.assertTrue(toucher.wait_idle())
        inline.assert_not_called()
        self.assertEqual(toucher.batches_written, 1)


class ForwardOnlyTests(unittest.TestCase):
    def test_last_seen_only_moves_forward(self) -> None:
        from app import db_participants, db_sessions

        class Cursor:
            def __init__(self, sink):
                self.sink = sink

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def execute(self, sql, params):
                self.sink.append((sql, params))

        class Conn:
            def __init__(self):
                self.sql = []

            def cursor(self):
                return Cursor(self.sql)

        conn = Conn()
        db_sessions.touch_session(conn, "sess-1", NOW)
        db_participants.touch_participant(conn, "part-1", NOW)
        for sql, params in conn.sql:
            self.assertIn("last_seen_at < %s", sql)
            self.assertEqual(params[0], params[-1])


if __name__ == "__main__":
    unittest.main()
