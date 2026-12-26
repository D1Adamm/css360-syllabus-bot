# Classroom preparation and the answer cache

Written 2026-11-10. **Deployed to production on 2026-12-25** (`1ea4c60`) with
the cache on, automatic preparation off (`CLASSROOM_AUTO_PREPARE=false`) and no
question selected, so nothing is stored until someone selects a question or
automatic preparation is turned on. In the code it is off by default. Tested on an isolated copy on the VM, including a load test
(2026-12-14; results under
[What has and has not been verified](#what-has-and-has-not-been-verified)).
This page says
what the feature does, how to operate it, what it does not cover, and how to
deploy it.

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
- it does **not** suggest the question to students. The Compare page's
  suggestions are unchanged;
- only the question's wording is used. Its example answer is never copied
  anywhere; every stored answer comes from the model pipelines.

## Automatic preparation (added 2026-12-13)

No professor has to do anything. During the preparation hours (default 22:00
to 06:00, server time), a check every 10 minutes:

1. adds each course's **approved** questions to its selection, newest first
   (the order the Compare page takes its suggestions from), until the course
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

**Importing questions.** The Classroom answers page has an **Import questions**
file picker: a JSON list of `{"question", "answer"}` pairs (optionally
`category`, `sourceSection`), the format of `scripts/import_manual_seeds.py`.
Pairs are stored approved and staff-authored, so the questions are prepared
that night. The answers are training data only: Compare shows only the four
models' own answers, and since this change a student's copy of the course's
examples has every answer but their own blanked.

## What students see

Prepared approved questions come first among the Compare suggestions (up to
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

The page then shows those answers as out of date, and **Prepare remaining
answers** regenerates them. Old rows are kept, so an earlier rating can still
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
  interrupted and offers **Prepare remaining answers**.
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
| `CLASSROOM_PREP_QUIET_SECONDS` | 120 | How long the site must be quiet before the next preparation generation |
| `CLASSROOM_PREP_STOP_GRACE_SECONDS` | 180 | How long after Stop before a run that has not ended is cancelled |
| `CLASSROOM_PREP_BATCH_SIZE` | 1 | Questions per batch; above 1, each approach is grouped within the batch |
| `CLASSROOM_AUTO_PREPARE` | on (when the cache is on) | `false` turns off automatic preparation only |
| `CLASSROOM_AUTO_PREPARE_HOURS` | `22-6` | Local hours, `start-end`, when automatic runs may start; one still going at the end is stopped. `0-0` means any hour (testing only) |
| `CLASSROOM_AUTO_PREPARE_MAX_QUESTIONS` | 50 | Automatic selection stops adding once a course has this many selected |
| `CLASSROOM_AUTO_PREPARE_CHECK_SECONDS` | 600 | How often the automatic check runs; `0` disables it |

The backend must run as one worker, as it already must
([deployment.md](deployment.md)): the queue, the shared generations and the
run all live in that process.

## Deploying it to production (done 2026-12-25)

These steps were run on 2026-12-25, from `53b0c8a` to `1ea4c60`, and are kept
as the record and for the way back. Step 8 was done with
`CLASSROOM_AUTO_PREPARE=false`. It follows the standing procedure in
[deployment.md](deployment.md#uwb-vm) and adds only what this
feature needs: one migration and, later, one setting. No Python dependency
changes, so there is no `pip install`; nothing changes under
`training/inference_service/`, so the fine-tuned service is not restarted. The
Node dependencies do change (security updates to react-router-dom, vite and
undici), so `npm ci` in step 6 is required.

Do it outside class time, with the test copy (ports 8011 and 5180) stopped.
The isolated test ([answer-cache-vm-test.md](answer-cache-vm-test.md)) passed
on 2026-12-14.

Everything up to the backend restart leaves production serving the old code,
so any step before it is a safe place to stop. The feature stays **off** until
step 8, but three things change as soon as steps 6 and 7 are done: the
Classroom answers page and its question import appear for staff, students stop
receiving other people's example answers with the course's examples, and the
Node security updates are in the published site.

### 1. Merge (on the development machine, on approval)

`feat/compare-answer-cache` is merged into `main` with `--no-ff` and pushed.
Nothing on the VM changes.

### 2. Before pulling (VM, read-only apart from the backup directory)

The VM is idle and in VM mode (expect the current commit, only the known
untracked files, three `active`, `MODE: VM (normal)`, and `0`):

```bash
cd ~/css360-syllabus-bot && git rev-parse --short HEAD && git status --short && systemctl --user is-active aiswe-backend aiswe-finetuned aiswe-gpu-failback.timer; ./scripts/classroom_gpu_mode.sh status | head -4; journalctl --user-unit aiswe-backend --since '-15 min' --no-pager -o cat | grep -c 'generation condition='
```

Migration 003 must already be in place, and the server's clock decides when
automatic preparation runs (both read-only; expect `2`, then the local time
zone):

```bash
cd ~/css360-syllabus-bot && (set -a && source backend/.env && set +a && psql "$DATABASE_URL" -Atc "select count(*) from information_schema.columns where (table_name, column_name) in (('evaluations','responses'),('training_runs','dataset_sha256'))"); date
```

If it is not `2`, stop: apply `003_evaluation_provenance_and_dataset_pinning.sql`
first, after the backup below. If the clock is UTC, set
`CLASSROOM_AUTO_PREPARE_HOURS` in step 8 to the UTC equivalent of the night.

Back up what a rollback would need, including the database (the fuller
backup in [deployment.md](deployment.md#before-pulling) also covers service
units and the Nginx configuration, which this deployment does not touch).
`~/backups/latest-deploy` remembers the directory if the shell is closed; get
it back with `B=$(cat ~/backups/latest-deploy)`:

```bash
B=~/backups/deploy-$(date -u +%Y%m%dT%H%M%SZ) && mkdir -p "$B" && chmod 700 "$B" && echo "$B" | tee ~/backups/latest-deploy
```
```bash
cd ~/css360-syllabus-bot && cp -a $(git ls-files --others --exclude-standard) "$B/" 2>/dev/null; cp -p backend/.env "$B/backend.env" && chmod 600 "$B/backend.env" && git rev-parse HEAD > "$B/previous-commit.txt" && (set -a && source backend/.env && set +a && pg_dump "$DATABASE_URL" -Fc -f "$B/db-before.dump") && cp -a /usr/share/nginx/html "$B/html" && ls -la "$B"
```

Check that the database backup is readable (expect a count of tables, at least
16, and no error). Do not go on without it:

```bash
pg_restore -l "$B/db-before.dump" | grep -c 'TABLE DATA'
```

What will arrive (expect exactly `backend/db/migrations/004_classroom_answer_cache.sql`,
`backend/db/schema.sql`, `package-lock.json` and `package.json`; no
`requirements.txt` and nothing under `training/inference_service/`):

```bash
cd ~/css360-syllabus-bot && git fetch origin && git log --oneline HEAD..origin/main && git diff --name-only HEAD origin/main | grep -E 'requirements\.txt|package(-lock)?\.json|training/inference_service/|backend/db/'
```

### 3. Pull (tracked files only; untracked and ignored files are not touched)

```bash
cd ~/css360-syllabus-bot && git pull --ff-only origin main && git rev-parse --short HEAD && git status --short
```

### 4. Tests under the VM's own Python (safe: no database, no `.env`)

```bash
cd ~/css360-syllabus-bot && backend/.venv/bin/python -m pytest backend/tests -q 2>&1 | tail -2 && backend/.venv/bin/python -m pytest training scripts -q 2>&1 | tail -2
```

### 5. Migration 004 (changes the production database: three new tables only)

It creates `classroom_questions`, `answer_cache` and `classroom_preparation`.
No existing table, column or row changes, and the old code ignores the new
tables, so it is safe to apply before the restart. Running it twice is a
no-op.

```bash
cd ~/css360-syllabus-bot && (set -a && source backend/.env && set +a && psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/db/migrations/004_classroom_answer_cache.sql && psql "$DATABASE_URL" -Atc "select count(*) from information_schema.tables where table_name in ('classroom_questions', 'answer_cache', 'classroom_preparation')")
```

Expect `3`.

### 6. Frontend (publishes the new build; Nginx is reloaded, not restarted)

```bash
cd ~/css360-syllabus-bot && npm ci && npm run build
```
```bash
cd ~/css360-syllabus-bot && sudo cp -a dist/. /usr/share/nginx/html/ && sudo restorecon -R /usr/share/nginx/html && sudo nginx -t && sudo systemctl reload nginx
```

### 7. Backend restart (the one moment of interruption; an in-flight generation fails once)

```bash
systemctl --user restart aiswe-backend && sleep 3 && curl -s http://127.0.0.1:8001/api/health && echo && systemctl --user show aiswe-backend -p ActiveState -p NRestarts && journalctl --user-unit aiswe-backend --since '-2 min' --no-pager -o cat | grep -iE 'traceback|error|Application startup complete' | tail -5
```

Then the standing checks in
[deployment.md](deployment.md#after-a-deployment), and with the feature still
off:

- a course's **Class** page opens, says classroom
  answers are switched off, and lists the course's questions;
- a question on the course's **Ask** page answers all four approaches as before.

At this point the deployment is complete and behaves as before, apart from the
new page and three extra fields on the generate responses.

### 8. Turn the feature on (a separate decision; needs a second backend restart)

Appends one line to `backend/.env` and prints nothing from the file:

```bash
cd ~/css360-syllabus-bot && grep -q '^ANSWER_CACHE_ENABLED=' backend/.env || printf '\nANSWER_CACHE_ENABLED=true\n' >> backend/.env; grep -c '^ANSWER_CACHE_ENABLED=true' backend/.env
```

Expect `1`, then restart the backend with the command in step 7.

**From this moment automatic preparation is on too.** That night, between
22:00 and 06:00 server time, every course's approved questions (up to 50 per
course) are selected and answered, one course at a time, at roughly 40 s per
question. To turn on stored answers without it, also append
`CLASSROOM_AUTO_PREPARE=false` before the restart.

To see it work without waiting for the night, prepare a
few questions for one course, ask one of them on Compare, and watch for a
`classroom preparation: … started` line followed by `generation` lines:

```bash
journalctl --user-unit aiswe-backend --since '-10 min' --no-pager -o cat | grep -E 'classroom preparation|generation condition=' | tail -12
```

The next morning, see what the night did (read-only):

```bash
cd ~/css360-syllabus-bot && (set -a && source backend/.env && set +a && psql "$DATABASE_URL" -c "select course_id, state, generated_count, failed_count, finished_at from classroom_preparation order by course_id"); journalctl --user-unit aiswe-backend --since yesterday --no-pager -o cat | grep 'auto-prepare' | tail -20
```

### Turning it off, and rolling back

Off, without undoing anything (stored answers stay and are simply not used):

```bash
cd ~/css360-syllabus-bot && sed -i 's/^ANSWER_CACHE_ENABLED=.*/ANSWER_CACHE_ENABLED=false/' backend/.env && grep -c '^ANSWER_CACHE_ENABLED=false' backend/.env
```

then restart the backend (step 7). To turn it on again, run the same command
with `false` changed to `true`.

That is the first thing to try for any problem that began at step 8. If the
problem began with the deployment itself (steps 6 and 7), put the previous
code and site back, as in [deployment.md](deployment.md#rolling-back):

```bash
B=$(cat ~/backups/latest-deploy) && cd ~/css360-syllabus-bot && git reset --hard "$(cat "$B/previous-commit.txt")" && git rev-parse --short HEAD && git status --short
```
```bash
B=$(cat ~/backups/latest-deploy) && sudo cp -a "$B/html/." /usr/share/nginx/html/ && sudo restorecon -R /usr/share/nginx/html && sudo nginx -t && sudo systemctl reload nginx
```

then restart the backend (step 7). `git reset --hard` discards changes to
tracked files only; untracked files stay. Do not pull again on the VM until
`main` carries a fix, or the pull brings the same code back.

**Leave the database alone.** The three new tables stay: the old code never
reads them (its PostgreSQL tests pass against a migrated database). Restoring
`db-before.dump` is not part of a rollback: it would erase every rating,
sign-up and question recorded since the backup. It is there only for damage to
the data itself.

If a step fails before step 7, nothing has reached users except, after step 6,
the new page files. Stop there and put back whichever of the two above has
already changed.

On Tillicum nothing changes for this feature; `git pull origin main` in the
cluster checkout keeps it in step whenever convenient.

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

## Found on the way, not changed

`backend/db/schema.sql` does not apply to an empty database in one pass: it
creates `idx_evaluations_participant_run` before the `ALTER TABLE` near the
end of the file that adds `evaluations.participant_id`. Production is
unaffected (it was built by migrations). A second pass succeeds. It is
unrelated to this feature and was left as it is.
