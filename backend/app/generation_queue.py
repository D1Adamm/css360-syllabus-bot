"""One bounded queue in front of every generation this backend asks for.

Why it exists
-------------
The VM has one CPU-only Ollama doing all generation, and the four Compare
conditions used to reach it through two locks that did not know about each
other: the backend's (Base, RAG, starter jobs) and the fine-tuned service's
(Fine-Tuned, Fine-Tuned + RAG). So two generations were always in flight
during a class, one for the base model and one for the course adapter. Those
two models share one weights file, and Ollama keeps at most one runner per
weights file, so every hand-off between them unloaded one model and loaded the
other (see docs/classroom-capacity.md). Nothing bounded the wait either: a
Base request waited for the backend lock for as long as Nginx allowed, and a
fine-tuned request spent its 120 s timeout queueing behind the service's lock
and came back 503 having done nothing.

What it does
------------
- At most `GENERATION_MAX_CONCURRENCY` generations run at once (default 1),
  counting the fine-tuned service's calls, which the backend makes. Raising it
  is a measured decision (`scripts/classroom_load_test.py`), not a default.
- A request that cannot start is queued. It is refused at once, with 503 and
  `{"code": "generation_busy"}`, when the queue is full or when the expected
  wait is clearly beyond the limit, and refused after
  `GENERATION_QUEUE_TIMEOUT_SECONDS` if its turn has not come. A refused
  request never reaches a model, so an abandoned request costs nothing.
- A refusal is "not yet", not "no". It says how many comparisons are ahead and
  about how long they take, and the page asks again by itself with the same
  comparison id. The id keeps the place it had when it first asked, so a class
  larger than the queue is served in the order it asked, and nobody has to
  press anything.
- The order is by comparison, then arrival: the four requests one student's
  Compare makes share the server-side time their first request arrived, so a
  student who asked first finishes first rather than every student getting
  three answers out of four. Without a comparison id a request is its own
  comparison, which is plain arrival order.
- Interactive requests always go before background work (starter seed
  generation), which waits without a time limit as it always has.
- A request whose client has gone (tab closed, page refreshed) leaves the
  queue instead of running.

Nothing about a prompt, an option or a model is decided here; this module
only decides when a generation may start.

Hooks for the classroom answer cache
------------------------------------
Four small context-local hooks, all inert unless something sets them
(`app.answer_cache`, `app.classroom_preparation`):

- `background_generation()` makes every turn taken inside it a background one,
  so classroom preparation runs the same generation code as a student request
  and still waits behind every student;
- `shared_request(...)` replaces the "is the client still there" check with one
  that covers every student sharing a generation, and reports when the turn
  starts;
- `collect_generation_details()` captures what the per-generation log line
  says (model, timings, engine), for a stored answer's provenance;
- `seconds_since_interactive_activity()` tells preparation whether students
  are using the site.
"""

from __future__ import annotations

import asyncio
import bisect
import contextvars
import itertools
import logging
import math
import os
import time
from collections import deque
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Awaitable, Callable, Iterator, Literal

from fastapi import HTTPException

logger = logging.getLogger(__name__)


def _ensure_visible_logs() -> None:
    """Make this logger's INFO lines reach the journal.

    Nothing in the backend configures logging, so an `app.*` INFO record falls
    through to Python's last-resort handler, which prints WARNING and above
    only. The per-generation timing line is INFO and is the point of this
    module's logging, so this one logger gets its own stderr handler (systemd
    sends stderr to the journal). `GENERATION_LOG_LEVEL=WARNING` quiets it.
    """
    level_name = (os.getenv("GENERATION_LOG_LEVEL") or "INFO").strip().upper()
    logger.setLevel(getattr(logging, level_name, logging.INFO))
    if not logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
        logger.addHandler(handler)


_ensure_visible_logs()

Priority =Literal["interactive", "background"]

DEFAULT_MAX_CONCURRENCY = 1
#: A backstop on held requests, not the time limit (the queue timeout and the
#: wait estimate are). Thirty students' first wave is about ninety requests
#: (Base and both fine-tuned conditions at once); 64 refused a third of a
#: burst that then drained in two minutes. 160 is forty students' four.
DEFAULT_MAX_WAITING = 160
#: Plus the 120 s generation timeout, this stays under Nginx's 300 s
#: `proxy_read_timeout`, so a student is told "busy" by us rather than shown
#: a gateway timeout by the proxy.
DEFAULT_QUEUE_TIMEOUT_SECONDS = 150.0
#: How often a waiting request checks whether its client is still there.
DISCONNECT_POLL_SECONDS = 1.0
#: Comparison ids are remembered this long after they were last heard from.
#: A student waiting in line asks again every few seconds, so a place lasts as
#: long as someone is there to want it and no longer.
COMPARISON_TTL_SECONDS = 600.0
#: A comparison that was told "not yet" and has not come back for this long is
#: no longer counted as being ahead of anyone: the student closed the page.
IN_LINE_SECONDS = 60.0
#: Generations in one comparison, for the wait a student is told.
GENERATIONS_PER_COMPARISON = 4
#: A page that asks again by itself (`LINE_HEADER`) is only held on the line
#: when its turn is about this close. Further back it is told where it is and
#: comes back, so a student sees "about 6 minutes" rather than a page that
#: says nothing for two and a half. It has to stay well above the longest
#: time between two asks (`LINE_ASK_AGAIN_MAX`), or the model could run dry.
LINE_HOLD_SECONDS = 45.0
LINE_ASK_AGAIN_MIN = 3.0
LINE_ASK_AGAIN_MAX = 20.0
#: What one generation is taken to cost before any has been timed.
UNTIMED_SERVICE_SECONDS = 8.0
#: A student's wait is told from the average of this many recent answers, not
#: from `EWMA_ALPHA`'s quick one: a two-second answer after a twelve-second one
#: must not halve the number on everyone's screen.
TOLD_ANSWERS = 40
#: Weight of the newest service time in the running estimate.
EWMA_ALPHA = 0.3
#: Refuse up front only when the estimated wait exceeds the limit by this
#: much. The estimate is built from recent service times, which swing with the
#: mix of conditions and with Ollama's prompt cache (a repeated question is
#: far cheaper). Refusing on a borderline estimate turned away requests that
#: would have been served in time; a borderline request waits instead, and
#: the queue timeout still bounds it.
ESTIMATE_REFUSAL_MARGIN = 1.5

BUSY_CODE = "generation_busy"
BUSY_MESSAGE = (
    "Many people are asking at the same moment and this answer could not start "
    "in time. Please try again in a minute."
)


def _positive_int_env(name: str, default: int) -> int:
    try:
        value = int((os.getenv(name) or "").strip() or default)
    except ValueError:
        return default
    return value if value >= 1 else default


def _positive_float_env(name: str, default: float) -> float:
    try:
        value = float((os.getenv(name) or "").strip() or default)
    except ValueError:
        return default
    return value if value > 0 else default


def configured_max_concurrency() -> int:
    return _positive_int_env("GENERATION_MAX_CONCURRENCY", DEFAULT_MAX_CONCURRENCY)


def configured_same_server_concurrency() -> int:
    """Answers one model server writes side by side (default 1: one at a time).

    Raise it only to what both Ollama servers' `OLLAMA_NUM_PARALLEL` and the
    fine-tuned service's `FINETUNED_MAX_CONCURRENCY` allow; see
    docs/classroom-capacity.md for what it gains and what it costs in memory.
    """
    return _positive_int_env("GENERATION_SAME_SERVER_CONCURRENCY", 1)


def configured_max_waiting() -> int:
    return _positive_int_env("GENERATION_MAX_WAITING", DEFAULT_MAX_WAITING)


def configured_queue_timeout() -> float:
    return _positive_float_env("GENERATION_QUEUE_TIMEOUT_SECONDS", DEFAULT_QUEUE_TIMEOUT_SECONDS)


# --------------------------------------------------------------------------- #
# Request context: which comparison, and is the client still there
# --------------------------------------------------------------------------- #

DisconnectCheck = Callable[[], Awaitable[bool]]

_comparison_id: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "generation_comparison_id", default=None
)
_disconnect_check: contextvars.ContextVar[DisconnectCheck | None] = contextvars.ContextVar(
    "generation_disconnect_check", default=None
)

_waits_in_line: contextvars.ContextVar[bool] = contextvars.ContextVar(
    "generation_waits_in_line", default=False
)

#: The header the Compare page sends with each of a comparison's four requests.
COMPARISON_HEADER = "x-comparison-id"
#: Sent with "1" by a page that asks again when told "not yet". Anything else
#: (a tab left open since before this existed, a script) is held as before.
LINE_HEADER = "x-waits-in-line"
MAX_COMPARISON_ID_LENGTH = 64


def bind_request(request: Any) -> None:
    """Attach the current HTTP request's comparison id and disconnect check.

    Called at the top of a generate route, in the route's own task, so the
    values are visible to every await beneath it. A malformed or oversized id
    is ignored rather than refused: ordering is a courtesy, not a contract.
    """
    raw = (request.headers.get(COMPARISON_HEADER) or "").strip()
    if raw and len(raw) <= MAX_COMPARISON_ID_LENGTH and raw.isprintable():
        _comparison_id.set(raw)
    else:
        _comparison_id.set(None)
    _waits_in_line.set(
        _comparison_id.get() is not None
        and (request.headers.get(LINE_HEADER) or "").strip() == "1"
    )
    _disconnect_check.set(request.is_disconnected)


# --------------------------------------------------------------------------- #
# Context-local hooks (see the module docstring)
# --------------------------------------------------------------------------- #

_priority_override: contextvars.ContextVar["Priority | None"] = contextvars.ContextVar(
    "generation_priority_override", default=None
)
_slot_listener: contextvars.ContextVar[Callable[[], None] | None] = contextvars.ContextVar(
    "generation_slot_listener", default=None
)
_generation_details: contextvars.ContextVar[dict[str, Any] | None] = contextvars.ContextVar(
    "generation_details", default=None
)


@contextmanager
def background_generation() -> Iterator[None]:
    """Every queue turn taken inside this block is a background turn.

    Background turns go after every interactive one, wait without a time
    limit, are never refused for capacity, and are left out of the wait
    estimate students are refused on.
    """
    token = _priority_override.set("background")
    try:
        yield
    finally:
        _priority_override.reset(token)


def is_background_generation() -> bool:
    return _priority_override.get() == "background"


@contextmanager
def shared_request(
    disconnected: DisconnectCheck | None, *, on_started: Callable[[], None] | None = None
) -> Iterator[None]:
    """Run a generation on behalf of several requests at once.

    `disconnected` answers "has everyone who wanted this gone?" in place of
    the one request's own check, so one student closing a tab does not take a
    shared generation out of the queue. `on_started` is called when the turn
    is granted, which is the moment a later request can safely join it.
    """
    check_token = _disconnect_check.set(disconnected)
    listener_token = _slot_listener.set(on_started)
    try:
        yield
    finally:
        _slot_listener.reset(listener_token)
        _disconnect_check.reset(check_token)


def current_disconnect_check() -> DisconnectCheck | None:
    """The calling request's own "is my client gone" check, if it has one."""
    return _disconnect_check.get()


@contextmanager
def collect_generation_details() -> Iterator[dict[str, Any]]:
    """Capture what `log_generation` and the callers record about a generation."""
    details: dict[str, Any] = {}
    token = _generation_details.set(details)
    try:
        yield details
    finally:
        _generation_details.reset(token)


def note_generation_detail(**fields: Any) -> None:
    """Add to the details being collected, if anything is collecting them."""
    details = _generation_details.get()
    if details is not None:
        details.update({key: value for key, value in fields.items() if value is not None})


class ClientDisconnected(HTTPException):
    """The client left while the request waited. Nobody reads this response."""

    def __init__(self) -> None:
        # 499 is Nginx's "client closed request"; it only ever reaches a log.
        super().__init__(status_code=499, detail="Client closed the request.")


def busy_exception(
    reason: str,
    retry_after: float,
    *,
    ahead: int | None = None,
    wait: float | None = None,
) -> HTTPException:
    """The refusal. `ahead` and `wait` say where in line the comparison is.

    The page asks again with the same comparison id, which keeps its place, so
    these are what it shows a student meanwhile: how many people are in front
    and about how long that takes.
    """
    seconds = int(min(300, max(LINE_ASK_AGAIN_MIN, math.ceil(retry_after))))
    return HTTPException(
        status_code=503,
        detail={
            "code": BUSY_CODE,
            "reason": reason,
            "message": BUSY_MESSAGE,
            "retryAfterSeconds": seconds,
            **({"comparisonsAhead": ahead} if ahead is not None else {}),
            **({"waitSeconds": int(math.ceil(wait))} if wait is not None else {}),
        },
        headers={"Retry-After": str(seconds)},
    )


def is_busy_exception(exc: BaseException) -> bool:
    return (
        isinstance(exc, HTTPException)
        and isinstance(exc.detail, dict)
        and exc.detail.get("code") == BUSY_CODE
    )


# --------------------------------------------------------------------------- #
# The queue
# --------------------------------------------------------------------------- #


@dataclass
class SlotInfo:
    """What a caller learns about its own turn, for its log line."""

    label: str
    queue_wait_seconds: float = 0.0
    ahead_at_entry: int = 0
    waiting_at_entry: int = 0


@dataclass(order=True)
class _Waiter:
    key: tuple[int, float, int]
    future: asyncio.Future = field(compare=False)
    priority: Priority = field(compare=False, default="interactive")
    label: str = field(compare=False, default="")


#: Which model server answers each approach. Answers from one server can be
#: written side by side by that server; two servers would fight over the CPU.
_SERVER = {"base": "base", "rag": "base", "fineTuned": "fineTuned", "fineTunedRag": "fineTuned"}


class GenerationQueue:
    def __init__(
        self,
        *,
        max_concurrency: int,
        max_waiting: int,
        queue_timeout: float,
        same_server: int = 1,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.max_concurrency = max(1, int(max_concurrency))
        #: Up to this many answers at once, as long as one server writes them all.
        self.same_server = max(1, int(same_server))
        self.max_waiting = max(1, int(max_waiting))
        self.queue_timeout = float(queue_timeout)
        self._clock = clock
        self._active = 0
        #: The answers being written together: their server, when the first
        #: started, and how many have started.
        self._group_server: str | None = None
        self._group_started = 0.0
        self._group_size = 0
        self._group_interactive = True
        self._waiters: list[_Waiter] = []
        self._sequence = itertools.count()
        #: comparison id -> [when it first asked, when it last asked]
        self._comparisons: dict[str, list[float]] = {}
        #: comparison id -> when it was last told "not yet"
        self._in_line: dict[str, float] = {}
        self._service_ewma: float | None = None
        #: Starts from an ordinary time, so that the first answers of the day,
        #: slow because a model is being loaded, do not set everybody's wait.
        self._recent_service: deque[float] = deque([UNTIMED_SERVICE_SECONDS] * 4, maxlen=TOLD_ANSWERS)
        self._interactive_active = 0
        self._last_interactive: float | None = None
        self.counters = {
            "started": 0,
            "completed": 0,
            "rejectedFull": 0,
            "rejectedEstimate": 0,
            "toldToWait": 0,
            "timedOut": 0,
            "clientGone": 0,
        }

    # -- state ---------------------------------------------------------------

    @property
    def active(self) -> int:
        return self._active

    def _interactive_waiting(self) -> int:
        return sum(1 for w in self._waiters if w.priority == "interactive")

    def snapshot(self) -> dict[str, Any]:
        return {
            "maxConcurrency": self.max_concurrency,
            "sameServerConcurrency": self.same_server,
            "maxWaiting": self.max_waiting,
            "queueTimeoutSeconds": self.queue_timeout,
            "active": self._active,
            "waiting": self._interactive_waiting(),
            "backgroundWaiting": len(self._waiters) - self._interactive_waiting(),
            "serviceSecondsEstimate": (
                round(self._service_ewma, 2) if self._service_ewma is not None else None
            ),
            **self.counters,
        }

    def note_interactive_activity(self) -> None:
        """A student was just served, whether or not a model had to run."""
        self._last_interactive = self._clock()

    def seconds_since_interactive_activity(self) -> float | None:
        """How long the site has been quiet: 0 while any student request is
        running or waiting, None when none has been seen since the process
        started, else the seconds since the last one finished or was answered."""
        if self._interactive_active > 0 or self._interactive_waiting() > 0:
            return 0.0
        if self._last_interactive is None:
            return None
        return max(0.0, self._clock() - self._last_interactive)

    def estimated_wait(self, ahead: int) -> float | None:
        """Seconds until a request with `ahead` interactive waiters in front starts."""
        if self._service_ewma is None:
            return None
        return (ahead + self._active) / self.max_concurrency * self._service_ewma

    def reset_estimate(self) -> None:
        """Forget recent service times: a different engine has a different speed."""
        self._service_ewma = None
        self._recent_service.clear()

    def _record_service(self, seconds: float) -> None:
        self._recent_service.append(seconds)
        if self._service_ewma is None:
            self._service_ewma = seconds
        else:
            self._service_ewma = EWMA_ALPHA * seconds + (1 - EWMA_ALPHA) * self._service_ewma

    def _usual_service(self) -> float:
        """Seconds one answer usually takes, with the slowest tenth held down to the rest."""
        times = sorted(self._recent_service) or [UNTIMED_SERVICE_SECONDS]
        slow = max(1, len(times) // 10)
        if len(times) > slow:
            times[-slow:] = [times[-slow - 1]] * slow
        return sum(times) / len(times)

    def _group_time(self, comparison_id: str | None, now: float) -> float:
        if comparison_id is None:
            return now
        for stale in [
            cid for cid, (_, seen) in self._comparisons.items() if now - seen > COMPARISON_TTL_SECONDS
        ]:
            del self._comparisons[stale]
        entry = self._comparisons.setdefault(comparison_id, [now, now])
        entry[1] = now
        return entry[0]

    # -- the line, as a student is told about it -------------------------------

    def _comparisons_ahead(self, group: float, now: float) -> int:
        """How many other people's comparisons go before one that began at `group`.

        Those waiting here, and those told "not yet" that are still asking:
        without the second kind the last of forty students would be told a
        short wait again and again.
        """
        for gone in [cid for cid, seen in self._in_line.items() if now - seen > IN_LINE_SECONDS]:
            del self._in_line[gone]
        ahead = {w.key[1] for w in self._waiters if w.priority == "interactive" and w.key[1] < group}
        for cid in self._in_line:
            entry = self._comparisons.get(cid)
            if entry is not None and entry[0] < group:
                ahead.add(entry[0])
        return len(ahead)

    def _refuse(
        self,
        reason: str,
        retry_after: float,
        *,
        comparison_id: str | None,
        group: float,
        now: float,
    ) -> HTTPException:
        """A refusal that keeps the comparison's place and says where it is."""
        if comparison_id is None:
            return busy_exception(reason, retry_after)
        self._in_line[comparison_id] = now
        ahead = self._comparisons_ahead(group, now)
        wait = (ahead + 1) * GENERATIONS_PER_COMPARISON * self._usual_service() / self.max_concurrency
        return busy_exception(reason, retry_after, ahead=ahead, wait=wait)

    def refuse_if_too_early(self, label: str) -> None:
        """Refuse now what `slot` would refuse anyway, before any work is done for it.

        The two syllabus approaches search the syllabus first, which uses the
        same CPU the answers do. A student waiting in line asks every few
        seconds, so that search must not be run just to be told "not yet".
        """
        if _priority_override.get() == "background":
            return
        if self._active < self.max_concurrency and not self._waiters:
            return
        now = self._clock()
        comparison_id = _comparison_id.get()
        group = self._group_time(comparison_id, now)
        if self._may_join(label, "interactive", group):
            return
        self._check_capacity(label, comparison_id=comparison_id, group=group, now=now)

    def _check_capacity(
        self, label: str, *, comparison_id: str | None, group: float, now: float
    ) -> None:
        ahead = sum(
            1 for w in self._waiters if w.priority == "interactive" and w.key[1] <= group
        )
        waiting = self._interactive_waiting()
        estimate = self.estimated_wait(ahead)
        info = SlotInfo(label=label, ahead_at_entry=ahead, waiting_at_entry=waiting)
        if waiting >= self.max_waiting:
            self.counters["rejectedFull"] += 1
            _log_rejection(label, "queue_full", info)
            raise self._refuse(
                "queue_full", estimate or self.queue_timeout,
                comparison_id=comparison_id, group=group, now=now,
            )
        if _waits_in_line.get():
            wait = estimate
            if wait is None:
                wait = (ahead + self._active) / self.max_concurrency * UNTIMED_SERVICE_SECONDS
            if wait > LINE_HOLD_SECONDS:
                self.counters["toldToWait"] += 1
                again = min(LINE_ASK_AGAIN_MAX, max(LINE_ASK_AGAIN_MIN, (wait - LINE_HOLD_SECONDS) / 2))
                raise self._refuse(
                    "in_line", again, comparison_id=comparison_id, group=group, now=now
                )
            return
        if estimate is not None and estimate > self.queue_timeout * ESTIMATE_REFUSAL_MARGIN:
            self.counters["rejectedEstimate"] += 1
            _log_rejection(label, "estimated_wait", info, estimate=estimate)
            raise self._refuse(
                "estimated_wait", estimate, comparison_id=comparison_id, group=group, now=now
            )

    # -- hand-off ------------------------------------------------------------

    def _start(self, label: str, priority: Priority) -> None:
        if self._active == 0:
            self._group_server = _SERVER.get(label) if priority == "interactive" else None
            self._group_started = self._clock()
            self._group_size = 0
            self._group_interactive = priority == "interactive"
        elif _SERVER.get(label) != self._group_server:
            self._group_server = None
        self._active += 1
        self._group_size += 1

    def _may_join(self, label: str, priority: Priority, began: float) -> bool:
        """Whether this answer can be written beside the ones being written now.

        Same server only, and never more than a group's worth past somebody
        who began earlier and needs the other server, so that one kind of
        answer cannot hold the CPU for a whole class.
        """
        if (
            self.same_server <= 1
            or priority != "interactive"
            or self._group_server is None
            or _SERVER.get(label) != self._group_server
            or self._active >= self.same_server
        ):
            return False
        return self._group_size < self.same_server or not any(
            w.key[1] < began and _SERVER.get(w.label) != self._group_server for w in self._waiters
        )

    def _next(self) -> _Waiter | None:
        for waiter in self._waiters:
            if self._active < self.max_concurrency or self._may_join(
                waiter.label, waiter.priority, waiter.key[1]
            ):
                return waiter
        return None

    def _fill(self) -> None:
        self._waiters = [w for w in self._waiters if not w.future.done()]
        while (waiter := self._next()) is not None:
            self._waiters.remove(waiter)
            self._start(waiter.label, waiter.priority)
            waiter.future.set_result(None)

    def _release(self) -> None:
        self._active -= 1
        if self._active == 0 and self._group_interactive and self._group_size > 0:
            # Per answer, however many were written together.
            self._record_service((self._clock() - self._group_started) / self._group_size)
        self._fill()

    def _remove(self, waiter: _Waiter) -> None:
        try:
            self._waiters.remove(waiter)
        except ValueError:
            pass

    async def _wait_turn(
        self,
        waiter: _Waiter,
        *,
        deadline: float | None,
        disconnected: DisconnectCheck | None,
    ) -> str | None:
        """Wait for the slot. Returns None when granted, else why not."""
        while True:
            remaining = None if deadline is None else deadline - self._clock()
            if remaining is not None and remaining <= 0:
                return "queue_timeout"
            step = DISCONNECT_POLL_SECONDS if disconnected is not None else remaining
            if remaining is not None and step is not None:
                step = min(step, remaining)
            done, _ = await asyncio.wait({waiter.future}, timeout=step)
            if done:
                return None
            if disconnected is not None and await disconnected():
                return "client_gone"

    @asynccontextmanager
    async def slot(
        self,
        label: str,
        *,
        priority: Priority = "interactive",
    ) -> AsyncIterator[SlotInfo]:
        priority = _priority_override.get() or priority
        info = SlotInfo(label=label)
        if priority == "interactive":
            self.note_interactive_activity()
        comparison_id = _comparison_id.get() if priority == "interactive" else None
        disconnected = _disconnect_check.get() if priority == "interactive" else None
        now = self._clock()
        waited = False
        # Recorded even when this request starts at once, so the comparison's
        # later requests (RAG after Base) keep the place it began with.
        group = self._group_time(comparison_id, now) if priority == "interactive" else now

        if (self._active < self.max_concurrency and not self._waiters) or (
            self._next() is None and self._may_join(label, priority, group)
        ):
            self._start(label, priority)
        else:
            waited = True
            rank = 0 if priority == "interactive" else 1
            waiter = _Waiter(
                key=(rank, group, next(self._sequence)),
                future=asyncio.get_running_loop().create_future(),
                priority=priority,
                label=label,
            )
            index = bisect.bisect(self._waiters, waiter)
            ahead = sum(1 for w in self._waiters[:index] if w.priority == "interactive")
            info.ahead_at_entry = ahead
            info.waiting_at_entry = self._interactive_waiting()

            if priority == "interactive":
                self._check_capacity(label, comparison_id=comparison_id, group=group, now=now)

            self._waiters.insert(index, waiter)
            deadline = now + self.queue_timeout if priority == "interactive" else None
            try:
                outcome = await self._wait_turn(waiter, deadline=deadline, disconnected=disconnected)
            except BaseException:
                self._abandon(waiter)
                raise
            if outcome is not None:
                self._abandon(waiter)
                info.queue_wait_seconds = self._clock() - now
                if outcome == "client_gone":
                    self.counters["clientGone"] += 1
                    _log_rejection(label, "client_gone", info)
                    raise ClientDisconnected()
                self.counters["timedOut"] += 1
                _log_rejection(label, "queue_timeout", info)
                raise self._refuse(
                    "queue_timeout",
                    self.estimated_wait(info.waiting_at_entry) or self.queue_timeout,
                    comparison_id=comparison_id,
                    group=group,
                    now=self._clock(),
                )

        info.queue_wait_seconds = self._clock() - now
        # The slot is held from here on; every path below must release it.
        try:
            if waited and disconnected is not None and await disconnected():
                self.counters["clientGone"] += 1
                _log_rejection(label, "client_gone", info)
                raise ClientDisconnected()
        except BaseException:
            self._release()
            raise

        self.counters["started"] += 1
        if comparison_id is not None:
            self._in_line.pop(comparison_id, None)
        if priority == "interactive":
            self._interactive_active += 1
        try:
            listener = _slot_listener.get()
            if listener is not None:
                listener()
            yield info
        finally:
            if priority == "interactive":
                self._interactive_active -= 1
                self.note_interactive_activity()
            self.counters["completed"] += 1
            self._release()

    def _abandon(self, waiter: _Waiter) -> None:
        """A waiter that gave up. If the slot reached it in the meantime, pass it on."""
        self._remove(waiter)
        if waiter.future.done() and not waiter.future.cancelled():
            self._release()
        else:
            waiter.future.cancel()


def _log_rejection(label: str, reason: str, info: SlotInfo, *, estimate: float | None = None) -> None:
    logger.warning(
        "generation condition=%s outcome=%s reason=%s queue_wait_ms=%d ahead=%d waiting=%d%s",
        label,
        "client_gone" if reason == "client_gone" else "busy",
        reason,
        int(info.queue_wait_seconds * 1000),
        info.ahead_at_entry,
        info.waiting_at_entry,
        f" estimated_wait_s={estimate:.0f}" if estimate is not None else "",
    )


_queue: GenerationQueue | None = None


def get_generation_queue() -> GenerationQueue:
    """The process-wide queue, built from the environment on first use."""
    global _queue
    if _queue is None:
        _queue = GenerationQueue(
            max_concurrency=configured_max_concurrency(),
            max_waiting=configured_max_waiting(),
            queue_timeout=configured_queue_timeout(),
            same_server=configured_same_server_concurrency(),
        )
    return _queue


def generation_slot(label: str, *, priority: Priority = "interactive"):
    return get_generation_queue().slot(label, priority=priority)


def refuse_if_too_early(label: str) -> None:
    get_generation_queue().refuse_if_too_early(label)


def reset_generation_queue_for_tests(queue: GenerationQueue | None = None) -> None:
    global _queue
    _queue = queue


# --------------------------------------------------------------------------- #
# One log line per generation
# --------------------------------------------------------------------------- #

#: Ollama's response durations are nanoseconds; these are the ones worth a log.
_OLLAMA_DURATIONS = (
    ("load_duration", "load_ms"),
    ("prompt_eval_duration", "prompt_eval_ms"),
    ("eval_duration", "eval_ms"),
    ("total_duration", "ollama_total_ms"),
)
_OLLAMA_COUNTS = (("prompt_eval_count", "prompt_tokens"), ("eval_count", "output_tokens"))
TIMING_KEYS = tuple(k for _, k in _OLLAMA_DURATIONS) + tuple(k for _, k in _OLLAMA_COUNTS)


def ollama_timings(data: Any) -> dict[str, int]:
    """Milliseconds and token counts from an Ollama `/api/chat` or `/api/generate` body.

    `load_ms` is the number that shows a model swap: near zero when the runner
    was resident, seconds when Ollama had to (re)load it for this request.
    """
    if not isinstance(data, dict):
        return {}
    timings: dict[str, int] = {}
    for source, target in _OLLAMA_DURATIONS:
        value = data.get(source)
        if isinstance(value, (int, float)) and value >= 0:
            timings[target] = int(value / 1_000_000)
    for source, target in _OLLAMA_COUNTS:
        value = data.get(source)
        if isinstance(value, int) and value >= 0:
            timings[target] = value
    return timings


def clean_timings(raw: Any) -> dict[str, int]:
    """Timings another service reported, restricted to the known integer keys."""
    if not isinstance(raw, dict):
        return {}
    return {
        key: int(raw[key])
        for key in TIMING_KEYS
        if isinstance(raw.get(key), (int, float)) and not isinstance(raw.get(key), bool) and raw[key] >= 0
    }


def log_generation(
    info: SlotInfo | None,
    *,
    model: str,
    outcome: str,
    elapsed_seconds: float,
    timings: dict[str, int] | None = None,
    reason: str | None = None,
    engine: str | None = None,
) -> None:
    """`generation condition=… model=… outcome=… queue_wait_ms=… load_ms=…`.

    No question text, prompt or answer: the line is for capacity, and a
    student's question does not belong in a service log.
    """
    note_generation_detail(
        model=model,
        outcome=outcome,
        engine=engine,
        elapsedMs=int(elapsed_seconds * 1000),
        queueWaitMs=int(info.queue_wait_seconds * 1000) if info is not None else None,
        timings=dict(timings) if timings else None,
    )
    parts = [
        f"condition={info.label if info else '-'}",
        f"model={model.replace(' ', '_')}",
        f"outcome={outcome}",
    ]
    if engine:
        parts.append(f"engine={engine}")
    if reason:
        parts.append(f"reason={reason}")
    if info is not None:
        parts.append(f"queue_wait_ms={int(info.queue_wait_seconds * 1000)}")
        parts.append(f"ahead={info.ahead_at_entry}")
    parts.append(f"elapsed_ms={int(elapsed_seconds * 1000)}")
    for key in TIMING_KEYS:
        if timings and key in timings:
            parts.append(f"{key}={timings[key]}")
    log = logger.info if outcome == "ok" else logger.warning
    log("generation %s", " ".join(parts))
