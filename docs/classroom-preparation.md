# Classroom preparation and the answer cache

How the answers to likely questions are written and saved before class. For what
to do before a class, use
[Get ready for class](guides/get-ready-for-class.md). This page explains exactly
what is stored, when a stored answer stops being used, and the settings.

On aiswe.uwb.edu the cache is on and automatic preparation is off
(`CLASSROOM_AUTO_PREPARE=false`), since 2026-12-25. In the code both the cache
and everything that depends on it are off until `ANSWER_CACHE_ENABLED=true`. How
it was put into production is in
[history/answer-cache-deployment.md](history/answer-cache-deployment.md).

## Why

The VM has one CPU-only model server, and one generation uses all of it
([classroom-capacity.md](classroom-capacity.md)). A class of forty asking four
approaches each cannot be answered live. The first generation of any answer is
the cost, so the answers a class is most likely to need are generated *before*
class, when nobody is waiting, and kept.

This does not raise the VM's capacity. A question nobody prepared still costs
four generations, and forty different unprepared questions will still be
turned away as busy. How much it helps depends on how often students ask a
prepared question.

## What staff do

Course staff (the course's professors, or an administrator) prepare
answers on the course's **Class** page.

1. **Choose questions.** The page lists the course's existing questions:
   staff-curated imports, AI-generated drafts, and behaviour examples (hidden
   until the Source filter asks for them). A student's contribution is listed
   only once an instructor has approved it. Rejected questions are not listed.
   Nothing is selected until someone ticks it, and a selection is saved as it
   is made. Questions whose answers are saved and current are listed apart,
   under **Already cached**: **Select all** and **Clear** never touch them.
   **Stop using** takes one out of use without deleting its answers, and **Use
   again** puts it back at once.
2. **Cache answers.** One button, **Cache N questions**, or **Cache the N
   newest questions** while nothing is ticked. The server asks each
   of the four approaches for its real answer to each selected question, one
   generation at a time, and stores every answer as soon as it exists.
3. **Stop** at any time. Everything prepared so far is kept and students can
   use it at once. The same button carries on later and
   generates only what is missing or out of date.

Selecting a question is separate from everything else about it:

- it does **not** approve the question for training, and approving a question
  does not select it;
- it only changes what students are offered if the question is also approved:
  approved questions with saved answers come first among the suggestions;
- only the question's wording is used. Its example answer is never copied
  anywhere; every stored answer comes from the model pipelines.

## Automatic preparation (added 2026-12-13)

No professor has to do anything. During the preparation hours (default 22:00
to 06:00, server time), a check every 10 minutes:

1. adds each course's **approved** questions to its selection, newest first
   (the order the student page takes its suggestions from), until the course
   has 50 selected. Staff selections are kept; automatic ones have no
   `selected_by`. Drafts and unreviewed student contributions are never added;
2. starts an ordinary run for the first course with an answer missing or out of
   date. One course at a time; a course whose automatic run did not finish is
   retried after an hour;
3. stops an automatic run still going when the hours end. A run staff started
   is never touched.

A new approved question, a new model version, a re-indexed syllabus or a
changed prompt is therefore picked up the next night. The code is
`backend/app/classroom_autoprepare.py`.

**Importing questions.** On the course's Questions page, **Add** then **Import
questions** takes a CSV with question and answer columns, or a JSON list of
`{"question", "answer"}` pairs (optionally `category`, `sourceSection`), the
format of `scripts/import_manual_seeds.py`.
Pairs are stored approved and staff-authored, so the questions are prepared
that night. The answers are training data only: the student page shows only the four
models' own answers, and since this change a student's copy of the course's
examples has every answer but their own blanked.

## What students see

Prepared approved questions come first among the suggestions (up to
12, then the usual ones), and when the server answers "busy" the page offers
them as buttons under the answers (`GET /api/courses/{id}/instant-questions`).
Otherwise nothing new. They type any question, or use the suggestions. If the
question matches a prepared one, each approach that has a stored answer
returns it in milliseconds; the others generate as usual. The four cards fill
in order, about 0.4 s apart, rather than all at once. Nothing says an answer
was prepared. A rating records the stored answer's id.

Matching is deliberately narrow: case, spacing, typographic quotes and a
trailing `?`, `!` or `.` are ignored, and nothing else. "When is Homework 2
due?" and "When's HW2 due?" are different questions. There is no semantic
matching.

## What is stored, and for whom

- An answer is stored or served **only** for a question that is currently
  selected for that course. Anything else a student types is answered live and
  never stored. Identical requests that arrive together share one generation
  in memory, which is gone when it finishes.
- With `ANSWER_MEMORY_MINUTES` set, the answer to a question nobody selected is
  also kept in the backend's memory for that long, so the next student who asks
  exactly the same thing gets it at once. It is never written to the database,
  holds no question text and no name, and a restart forgets it. It is dropped
  by the same changes that retire a stored answer.
- A stored row holds the answer exactly as the pipeline returned it (with its
  sources), what produced it, and when. It holds no participant, user or
  session.
- Never stored: a failure, an empty answer, an answer from classroom GPU mode,
  or an answer whose configuration changed while it was being generated.
- If the cache cannot be read or written, the request is answered live. The
  cache is never the reason a request fails.

## When a stored answer stops being used

Automatically, with nothing to clear. Each row is stored under a fingerprint
of everything that decides the answer, and a changed input is a different
fingerprint:

| Change | Affects |
|---|---|
| Base model rebuilt or re-pulled (Ollama digest) | Base, RAG |
| Course adapter rebuilt (Ollama digest) | Fine-Tuned, Fine-Tuned + RAG |
| Another course model version activated | Fine-Tuned, Fine-Tuned + RAG |
| Embedding model changed | RAG, Fine-Tuned + RAG |
| Ollama upgraded | Whatever that server answers |
| Syllabus replaced or re-indexed with different content | RAG, Fine-Tuned + RAG |
| Prompt wording, decoding options, classroom profile | The approaches using them |
| Retrieval code edited (`course_rag.py`, `rag.py`, `retrieval_diversity.py`, `retrieval_facets.py`, `grounded_rag.py`) | RAG, Fine-Tuned + RAG |
| The VM's CPU model | All |
| A question deselected, rejected, deleted or reworded | That question |

The page then shows those answers as out of date, and **Cache N questions** regenerates them. Old rows are kept, so an earlier rating can still
be traced to the answer it was given.

Two things to know:

- **A deploy that edits a retrieval module retires every stored RAG and
  Fine-Tuned + RAG answer**, even for a comment. Re-prepare after such a
  deploy.
- **Not covered:** the fine-tuned service's `FINETUNED_NUM_CTX` setting, which
  the backend cannot see. If it is ever changed, re-prepare.

If the backend cannot establish what would answer (the fine-tuned service is
down, a model is not installed), it neither reads nor writes the cache for
that approach, and the page says the approach cannot be prepared right now.
The course model's digest is read from the Ollama server the fine-tuned
service itself reports using, so the two servers are not assumed to share
anything.

## How a run behaves

- **One run at a time** on the server, and one generation at a time within it,
  through the existing generation queue at background priority. Every student
  request goes first.
- **Quiet period.** The next generation starts only when no student request,
  in any course, has been active or waiting for `CLASSROOM_PREP_QUIET_SECONDS`
  (default 120). A stored answer served to a student counts as activity. The
  page says "Waiting for students to finish" meanwhile. This is server-wide on
  purpose: the second Ollama holds one course's adapter at a time, so
  preparing one course during another's class would swap that class's model
  out.
- **Not in classroom GPU mode.** A run will not start, and stops if the mode
  switches. Nothing is read from or written to the cache in GPU mode.
- **Stop is graceful.** Work that has not reached a model is dropped at once.
  A generation that is running finishes and its answer is kept; every model
  call has a 120 s timeout. A run that has still not ended
  `CLASSROOM_PREP_STOP_GRACE_SECONDS` (default 180) after Stop is cancelled,
  so the page can never stay on "Stopping". That last resort drops the
  backend's connection only: Ollama may go on computing that one answer for a
  while. Preparation starts nothing after it, so the only possible overlap is
  with a student's request.
- **Failures.** A failed answer is skipped for the rest of that run. If the
  fine-tuned model does not respond, both fine-tuned approaches are skipped
  for the run and Base and RAG continue. Three failures in a row end the run
  as failed, with the reason. Retrying is the same button.
- **Restart.** Stored answers survive. At most the one answer being generated
  is lost. Nothing resumes on its own; the page reports that the run was
  interrupted and offers **Cache N questions**.
- **An approach that is unavailable** (a model lookup failed) is looked up
  once more, fresh, before the run decides there is nothing left to do. If it
  is still unavailable the run ends as *stopped*, naming the approaches, not
  as *completed*. A model lookup that fails is retried after 5 seconds, not 30.
- **Slow database writes.** The run and its task appear together, so a status
  read while the run's row is being written sees the run (before, it could be
  forgotten and reported as "interrupted when the server restarted" while it
  carried on). Late writes from an ended run cannot change the next run's row.
- **Order.** Question by question, in the card order. Batching by approach
  (`CLASSROOM_PREP_BATCH_SIZE`) exists but is off: it should be turned on only
  if `scripts/answer_repeatability_check.py` shows a real saving on the VM.

## Settings

All in `backend/.env`; the backend reads them at start.

| Variable | Default | Meaning |
|---|---|---|
| `ANSWER_CACHE_ENABLED` | off | `true` turns on stored answers, sharing of identical concurrent requests, and preparation. Off, the application behaves exactly as before |
| `ANSWER_MEMORY_MINUTES` | off | How long the answer to a question nobody selected is kept in memory for the next student who asks it. Needs the cache on |
| `CLASSROOM_PREP_QUIET_SECONDS` | 120 | How long the site must be quiet before the next preparation generation |
| `CLASSROOM_PREP_STOP_GRACE_SECONDS` | 180 | How long after Stop before a run that has not ended is cancelled |
| `CLASSROOM_PREP_BATCH_SIZE` | 1 | Questions per batch; above 1, each approach is grouped within the batch |
| `CLASSROOM_AUTO_PREPARE` | on (when the cache is on) | `false` turns off automatic preparation only |
| `CLASSROOM_AUTO_PREPARE_HOURS` | `22-6` | Local hours, `start-end`, when automatic runs may start; one still going at the end is stopped. `0-0` means any hour (testing only) |
| `CLASSROOM_AUTO_PREPARE_MAX_QUESTIONS` | 50 | Automatic selection stops adding once a course has this many selected |
| `CLASSROOM_AUTO_PREPARE_CHECK_SECONDS` | 600 | How often the automatic check runs; `0` disables it |

The backend must run as one worker, as it already must: the queue, the shared generations and the
run all live in that process.

## The preparation page and a slow server

- The status read is one PostgreSQL read (read-only, so it never waits on a
  commit) plus the approaches' identities, which come from the last lookup
  while a refresh runs behind (display only: serving, storing and the run use
  current identities). Concurrent lookups of one Ollama server share one
  request.
- A selection change is a write and waits for its commit. The page shows the
  choice at once and says it is saving; a status read sent before a change is
  dropped when it arrives, and the page asks for the next status only after
  the previous one answered.
- A session check that gets no answer keeps a known session and, on a fresh
  page, offers "Try again" instead of the sign-in page. Only the backend
  saying nobody is signed in leads to sign-in.
- Session activity (`last_seen_at`) is written by a background thread, so an
  ordinary page load is not a write and never waits for the disk.

**VM storage (2026-12-06, not an application problem).** On AISWE, commits
took 5–6 s while idle and sometimes minutes: XFS log workers for both LVM
volumes were stuck in uninterruptible I/O (one for over an hour) while almost
nothing was being written, and the disk's average write latency since boot
was 57–80 ms. Production's PostgreSQL is on the same disk. PostgreSQL's
durability settings are the defaults and stay that way; the storage is for
whoever runs the VM.

## What has and has not been verified

Verified locally (2026-11-10):

- The automated suites: cache rules, fingerprint coverage, request sharing,
  preparation (stop, resume, restart, failures, priority), routes and
  permissions, the page, and the staggered reveal.
- The SQL, against a real PostgreSQL 16 (`tests/test_answer_cache_postgres.py`,
  opt-in with `TEST_DATABASE_URL`).
- The whole thing on a laptop against a real backend, PostgreSQL and Ollama,
  for Base and RAG: selecting, preparing, stopping, resuming, killing the
  backend mid-run and recovering, a prepared question served from the store
  (Base shown at 0.4 s, RAG at 0.8 s, no model run), and six identical
  uncached requests costing one generation.

Verified on the VM's isolated test copy (2026-12-13 and 2026-12-14):

- All four approaches, including the two fine-tuned ones, prepared and served
  from the store; automatic preparation started by itself and finished CSS
  360E's three questions (12 answers, 0 failed).
- A load test at `3aefbee` (CSS 360E, 3 prepared questions, 70% of students
  asking a prepared one, the rest typing their own):

  | Students | Got all four answers | Answers refused as busy | Timeouts, other failures |
  |---|---|---|---|
  | 10 | 10 | 0 of 40 | 0 |
  | 20 | 18 | 6 of 80 | 0 |
  | 40 | 32 | 24 of 160 | 0 |

  The median answer took 0.4 to 2.4 s; the slowest 5% took between about 40 s
  and 162 s.

Verified on a trial merge with `main` at `53b0c8a` (2026-12-25, development
machine): every automated suite, the production build, and migration 004
applied twice to a PostgreSQL 16 database built from `main`'s schema.

Not verified:

- **Stored answers on the live site.** Checked there: the pages, a live Compare,
  and 0 questions selected and 0 answers stored after the cache was turned on.
- **A whole night of automatic preparation** at the default hours and with
  many questions.
- **How often VM answers repeat**, and whether batching saves time there
  (`scripts/answer_repeatability_check.py`).
- **A real class.** The load test assumed 70% prepared questions; a class that
  types more of its own will see more busy answers.
