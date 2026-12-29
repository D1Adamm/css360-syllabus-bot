# Architecture

What the system does today, and why it is shaped this way. For setup see the
root [README](../README.md); for operating the cluster side see
[tillicum-operations.md](tillicum-operations.md).

---

## The whole system

Where each workflow runs, and how far each has been verified, is summarised in
[workflows.md](history/workflows.md).

```
Browser (React 19 + TypeScript + Vite, built by Vite, served by Nginx)
  │
  │  every request path is under /api
  ▼
FastAPI (uvicorn, 127.0.0.1:8001)
  │   every browser request carries session cookies; every route names its guard
  │
  ├──► PostgreSQL              system of record for all application state,
  │                            sessions and identity included
  │
  ├──► Ollama (localhost)      Base generation, RAG generation, embeddings
  │
  ├──► local disk              uploaded syllabi, extracted text, embedding
  │                            indexes, prepared training datasets
  │
  ├──► fine-tuned service     FastAPI → http://127.0.0.1:9001 (loopback)
  │     (ollama_service.py)   → local Ollama → per-course model
  │                             (llama3.2:3b + that course's adapter)
  │
  └──► Tillicum
        ├─ training queue,        cluster → outbound HTTPS → /api/training-queue
        │  publication reports
        └─ fine-tuned inference   emergency fallback only: the same :9001 as the
                                  local end of an SSH tunnel → compute node → GPU
```

Two boundaries do the structural work:

**The browser never reaches PostgreSQL.** Every read and write goes through
FastAPI, which is what makes course scoping enforceable in one place instead of
in every component.

**The cluster never holds a database connection.** Tillicum is not on the
database's network, and exposing PostgreSQL beyond the VM to make a queue work
would be a bad trade. So the cluster makes outbound HTTPS calls to
`/api/training-queue`, authenticated with a shared worker token that reaches
those endpoints and nothing else. It is not a database credential and cannot be
used as one.

---

## Course isolation

`courseId` is the partition key for the entire system. It matches
`^[a-z0-9]+(?:-[a-z0-9]+)*$` and is validated at every boundary it crosses —
`assert_valid_course_id` in the backend, `assertValidCourseId` in the frontend,
`validate_course_id` in the cluster scripts. The rule is restated rather than
shared because the three run in different languages on different machines, and
each one is the last line of defence where it sits.

Isolation is mostly *structural* rather than checked:

- Every course-scoped table has `course_id` in its primary key.
- `course_models.course_id` is a primary key, so a version registered for one
  course cannot land on another — there is no shape of the request that writes a
  different course's row.
- Artifact and index paths are built from the validated id, so a traversal
  attempt is a name that fails validation, not a path that escapes.
- Fine-tuned requests carry the course, the adapter is resolved from it, and the
  response echoes which course answered. The backend discards a response naming a
  different course.

---

## Identity and access

Three kinds of caller, two of them with sessions in the browser and one with a
header token from the cluster:

| Caller | Identity | Where it lives | Reaches |
| --- | --- | --- | --- |
| Student | An anonymous **participant** per course: a random UUID bound to one course, created when a classroom code is redeemed. No name, email or NetID exists to store | `sml_participant` cookie (one session token per joined course, dot-separated, up to 20) → `auth_sessions` → `participants` | The student pages and APIs of the courses this browser joined |
| Professor | A `users` row with global role `professor`, plus `course_memberships` for each course they instruct | `sml_staff` cookie → `auth_sessions` → `users` | Course-scoped staff routes for member courses only |
| Administrator | A `users` row with global role `admin`. No memberships needed | same cookie | Every course, `/api/admin`, the training queue's browser side |
| Tillicum runner | `TRAINING_WORKER_TOKEN` header | `backend/.env`, `.env.local` | `/api/training-queue` and nothing else |

**Role and membership are separate.** `users.role` says what kind of staff
someone is; `course_memberships` says which courses a professor may touch. A
professor with no memberships sees no courses. A professor never gains a course
by editing a URL, a body or an id: the guard compares the course in the *path*
against the membership table on every request.

**One browser, several courses.** Joining a course adds its session token to the
participant cookie beside the others; nothing is replaced. Each course keeps its
own participant, so research data stays attributed per course and a student in
two courses is still two unrelated participants. A cookie from before this
held a single token, which is read as a list of one.

**Two cookies, on purpose.** A professor can open their own course's class code
in the same browser, walk the student flow as an anonymous participant, and
return to the professor pages without signing out. Their test ratings land under
a participant like any student's.

**Administrator preview.** An administrator never redeems a classroom code, so
on a course's student pages they hold no participant identity and are in
preview: the same pages, the same four generation routes for that course, and a
banner on every page saying nothing submitted is saved. Evaluate submits to
`POST /api/db/courses/{id}/evaluations/preview`, an administrator-only route
that validates a rating exactly as the real route does and stores nothing;
Contribute's form submits nowhere. No participant or session is created, the
participant-only route is unchanged, and the button that opens
it is only a link to that course's Ask and rate page.

**Asking as staff.** Professors and administrators can also ask from a course's
**Ask** page, which shows the same four answers and saves nothing. A professor
who wants the student pages themselves joins with the class code, as described
above.

**Sessions are rows.** The cookie holds a 256-bit random token; `auth_sessions`
holds its SHA-256, the principal, an absolute deadline, and `last_seen_at` for
the idle rule. Sign-out, disabling an account, and changing a password revoke
rows, so they take effect on the next request. Cookies are `HttpOnly; Secure;
SameSite=Lax; Path=/api`.

**Invitations are rows too.** `invitations` holds four kinds: a reusable
`student` classroom code (six characters from an unambiguous alphabet, stored as
typed because it has to be shown again and grants only a seat in the class), and
single-use `professor`, `admin` and `reset` links whose 256-bit tokens are stored
only as hashes and shown exactly once. Redemption is one conditional `UPDATE …
RETURNING`, so two people racing a single-use link cannot both win. Every
create, revoke and staff acceptance writes `admin_actions`.

**Guards are declared, and checked for.** Every route in `main.py`,
`db_routes.py`, `admin_routes.py` and `student_invite_routes.py` takes its guard
as a handler parameter (`require_admin`, `require_course_staff`,
`require_course_access`, `require_participant`, …; `app/auth/dependencies.py`).
`tests/route_classification.py` names every
route and its class; `test_route_auth_coverage.py` fails the suite for any route
mounted without a class or without the guard its class requires, and
`test_authorization_matrix.py` drives every route with six kinds of principal.
The four generation routes take the course from the body and authorize it
explicitly before any model is asked anything.

**What a student never sees.** A participant lists only their own ratings, and of
the examples only the instructor-approved ones plus their own contributions, with
review notes, validation and evidence stripped. Their home page shows counts
from a counts-only endpoint. Attribution comes from the session, never from a
request body; the evaluation id is allocated server-side.

**CSRF.** `SameSite=Lax` plus a required custom header on every
cookie-authenticated mutation, plus an `Origin` check against the site's
origins. Login, join and invitation acceptance require the header too.

**The frontend guards are navigation.** `src/components/auth/RouteGuards.tsx`
sends a browser to sign-in, the join page or an explanation based on the cached
session; the backend makes the same decision again for every request the page
issues, and the backend's answer is the one that counts.

---

## Request flows

### Base and RAG (local, no GPU)

```
POST /api/base-model/generate     → Ollama llama3.2:3b, no context
POST /api/rag/generate            → retrieve from backend/data/indexes/{courseId}.json
                                    → prompt Ollama with the passages
```

Both hit the same CPU-bound Ollama process, so the Compare page issues them
**sequentially**; the ordering is covered by tests. Every generation (these
two, both fine-tuned conditions and starter jobs) also takes a turn in the
backend's one bounded queue (`app/generation_queue.py`), so a class cannot
start more work than the CPU can do; see
[classroom-capacity.md](classroom-capacity.md).

Retrieval is course-local: the index is built from that course's uploaded
syllabus at upload time and lives beside it on disk.

### Fine-Tuned and Fine-Tuned + RAG

```
POST /api/fine-tuned/generate     { courseId, question }
POST /api/fine-tuned-rag/generate { courseId, question }  ← retrieves first, then this
   │
   ├─ resolve which version answers for this course   (PostgreSQL)
   ├─ POST FINETUNED_SERVICE_URL/generate { courseId, modelVersion, question }
   │     → local Ollama, the model mapped to that course and version
   │       (llama3.2:3b with the course's adapter merged in)
   └─ verify the response names the course that was asked for
```

An administrator can also ask for a specific version, for comparing a newly
trained one against the one students get:

```
POST /api/model-testing/generate { courseId, mode, modelVersion, question }
```

Administrator-only, and the only route that reads a version from a request.
`mode` is `fineTuned`, `fineTunedRag` or `rag` (the control, which has no
version). `modelVersion` must be registered for the course and `ready`; it need
be neither current nor published, so a version under test can be answered from
without changing anything a student's request reads. Retrieval, prompting and
the client are the production functions, unmodified. The response names the
version that answered, and a service that answered from any other version is
refused rather than reported. Nothing is written: not `current_version`, not
`deployment`, not an evaluation.

RAG and Fine-Tuned + RAG are one path (`backend/app/grounded_rag.py`) with one
argument saying which weights answer. Both retrieve through the same function,
render the same grounded prompt (`backend/app/grounded_generation.py`), and
generate through the same `/api/chat` call shape with the same greedy options,
context window (4096) and output cap (256); the base model is asked by the
backend, the course adapter by the fine-tuned service, and a test pins the two
option sets equal. The comparison between them is therefore a comparison of
weights. Base has its own instruction prompt, which gives it no course content and
asks for a best general-knowledge answer instead of a refusal, and plain Fine-Tuned
the bare question, as the secondary no-retrieval pair, decoded with the same
options. `POST /api/model-testing/pair` (administrators) answers one retrieval
and one prompt with both models and returns the prompt and the chunks.

### The CSS 360 controlled benchmark (research, off by default)

```
POST /api/research/css360/benchmark/pair        { question, conditions? }
POST /api/research/css360/benchmark/standalone  { question, conditions? }
   │  Authorization: Bearer <CSS360_BENCHMARK_TOKEN>; 404 unless enabled and configured
   ├─ course fixed to CSS 360, topK fixed, one retrieval, one grounded prompt (pair)
   ├─ POST CSS360_BENCHMARK_SERVICE_URL/generate { alias, prompt }   per condition
   │     → training/inference_service/benchmark_service.py (127.0.0.1:9002)
   │       alias → Ollama tag from CSS360_BENCHMARK_OLLAMA_MODELS; one decoding recipe
   └─ every answer labelled from evaluation/model_lineage.json
```

A research route for the controlled comparison the evolution record calls
for, separate from everything above: its own bearer token (no session), its
own inference service and mapping (not `FINETUNED_SERVICE_URL`, not
`FINETUNED_OLLAMA_MODELS`), fixed aliases `base`, `v2`, `v3`, `v4_vm`,
`v4_tillicum` rather than registry versions, no database, and nothing
registered or promoted. Each condition is timed and isolated; the response
carries the prompt bytes, their SHA-256, the ordered chunks and their
SHA-256, the decoding options, and the lineage projection of each artifact.
See [css360-benchmark-endpoint.md](css360-benchmark-endpoint.md).

`FINETUNED_SERVICE_URL` points at `http://127.0.0.1:9001` on the VM. That is
`training/inference_service/ollama_service.py`, a loopback-only service that
answers the same `/health` and `/generate` contract the Tillicum GPU service
does, but by asking the VM's own Ollama for a per-course model. It runs as the
systemd user unit `aiswe-finetuned` (tracked as
`training/inference_service/aiswe-finetuned.service`, operated by
`scripts/aiswe_finetuned.sh`), enabled at boot and restarted on failure, so
answering questions needs nothing outside the VM. Which course maps to which
Ollama model is configuration (`FINETUNED_OLLAMA_MODELS`, in
`~/.config/aiswe/finetuned.env`); an unmapped course is refused, never
answered by another course's model.

The Tillicum GPU service (`training/inference_service/app.py`) is kept as the
emergency fallback and reference implementation. Its tunnel helper forwards the
same `127.0.0.1:9001` to whichever compute node holds the allocation, so the
backend cannot tell the two apart — and the two must not run at once: the
tunnel script refuses while the unit is active, and the unit refuses while the
tunnel owns the port.

The course models are served by a second Ollama server on `127.0.0.1:11435`
(system unit `ollama-finetuned`, same model store). A course model is
`FROM llama3.2:3b` + `ADAPTER`, so it shares the base model's weights file, and
one Ollama keeps only one runner per weights file: on one server, Base and a
course model would unload each other on nearly every request. The backend's
generation queue bounds both servers together. See
[classroom-capacity.md](classroom-capacity.md).

---

## Registered, published, served

Three different facts about a model version. Conflating any two of them caused a
real outage, so they are kept apart deliberately.

| Fact | Where it lives | Means |
| --- | --- | --- |
| **Registered / ready** | `course_model_versions.status = 'ready'` | A usable adapter exists somewhere |
| **Published** | `course_model_versions.deployment = 'online'` | The version chosen to serve — **this is what inference resolves** |
| **Servable on the VM** | `FINETUNED_OLLAMA_MODELS` in `~/.config/aiswe/finetuned.env`, and the Ollama model it names | The VM-local service can answer that course and version. Checked by its `/health` and by `verify_finetuned_production.py` |
| **Fallback session** | `serving_sessions` | The Tillicum GPU fallback is running right now. Normally none; the VM-local service records nothing here |
| **Newest** | `course_models.current_version` | The most recent registered version — what a professor is shown |

A successful training run registers a new version and moves `current_version` to
it. It does **not** change what answers questions: serving it is a deliberate
operator action. The training job sends the files to the backend, which installs
and maps the version by itself (`backend/app/model_delivery.py`, running
`scripts/install_finetuned_adapter.py` and `scripts/aiswe_finetuned.sh
set-mapping`). An administrator then presses **Give to class** on the course's
Model page (`POST /api/db/courses/{id}/model-versions/{v}/activate`, administrators
only). Activation asks the fine-tuned service's `/health` whether it can serve
that exact course and version, and writes nothing unless it can; only then is
the version published and inference switches. Rollback is activating the older
version, under the same check. Registration can never do this: a training run
lands `offline`, and the registration route refuses `deployment=online`.

Tillicum's `training/promote_qlora_adapter.sh` still records a publication too —
the legacy path — after copying the adapter into the GPU fallback's serving
tree. Its report is held to the same check as activation
(`backend/app/model_publication.py`): the backend asks the fine-tuned service
first and writes nothing unless it lists that course and version, so a
publication the VM cannot serve is refused (the script exits 3 and says so)
rather than recorded.

Resolution reads only the activated version: `deployment = online` and
`ready`. `current_version` is never consulted, so registering a version — from
a training run or by hand — cannot move a single request. A course with no
activated version has no Fine-Tuned or Fine-Tuned + RAG answers; students get
the ordinary "not available yet" response. (Until CSS 360D and CSS 360E were
explicitly activated, resolution fell back to `current_version` for a course
with nothing published; that fallback has been removed.)

Answering a question involves none of the publication machinery: the backend
reads the published version from PostgreSQL and asks the VM-local service, with
no Tillicum allocation, serving tree, session or tunnel. A fallback session
ending does not unpublish anything either.

---

## The training lifecycle

```
professor requests a model              model_requests: requested
admin prepares the dataset              → data/exports/{courseId}/ (+ manifest checksums)
admin queues a run                      training_runs: queued
operator runs one command on Tillicum   claimed → dataset downloaded and verified
                                        → submitted (Slurm job id recorded)
Slurm trains
the job reports its own completion      → succeeded, model version registered
                                        → model_requests: ready
operator installs + maps it on the VM   → Ollama model, FINETUNED_OLLAMA_MODELS entry
admin activates it (the course's Model page)     → service checked; deployment: online; inference switches
```

Properties that matter:

- **The dataset travels over the same credential the worker already holds.** It
  is fetched from a protected backend endpoint, verified against manifest
  checksums, and written atomically. There is no `rsync` step in the normal path.
- **Every report is persisted to the shared filesystem before it is sent.** A
  process killed between deciding to report and finishing the attempt is
  indistinguishable from one that never tried; only the file on disk makes the
  difference recoverable. The next queue run delivers it.
- **Callbacks are idempotent, keyed by run.** A redelivered completion finds the
  version its first delivery created rather than allocating a new one — enforced
  by a unique index as well as by a read.
- **A superseded run cannot report.** If an admin retried a run, a late callback
  from the retired one is refused with 409 rather than moving state out from
  under its replacement.
- **A run that already has a Slurm job id is never submitted again**, so an
  ambiguous network failure cannot produce two GPU jobs for one run.
- **A finished run stays finished.** A worker callback for a run that is
  already `succeeded` or `failed` — a replayed submission report, a late
  failure, a release, a completion with the other outcome — is refused with 409
  rather than moving the run back to `submitted` or `queued` and the request
  back to `training`. The worker marks its local record reported once a
  completion has been accepted, so it never replays the submission of a run
  whose completion already landed.

---

## Rules to keep when you change something

- **One owner of `127.0.0.1:9001`**: the VM unit or the emergency tunnel, never
  both. The scripts enforce it; do not start either by hand.
- **Serving follows activation.** Registering, training, publishing from
  Tillicum or mapping on the VM never changes which version answers; only
  activation (or a publication that passes the same check) does, and both
  refuse a version the fine-tuned service cannot serve.
- **The mode file decides GPU mode.** `~/.config/aiswe/generation-mode.json`
  is read before every generation; `classroom_gpu_mode.sh` and the watchdog are
  its only writers.
- **A fast-forward pull changes tracked files only.** Untracked local files,
  ignored env files and every model artifact survive it; never run
  `git clean`, `git stash -u` or `git checkout .`
  on the VM or Tillicum.

---

## Where state lives, and what owns it

| State | Owner | Notes |
| --- | --- | --- |
| Courses, seeds, evaluations, model registry, training queue | PostgreSQL | Reached only through FastAPI |
| Accounts, memberships, invitations, participants, sessions, audit | PostgreSQL | Tokens stored hashed; participants carry nothing identifying |
| Uploaded syllabi and extracted text | VM local disk | `backend/course_data/{courseId}/` |
| Embedding indexes | VM local disk | `backend/data/indexes/{courseId}.json`. Retrieval reads the file; `courses.chunk_count` mirrors its size and is rewritten by `reindex_course.py` |
| Prepared training datasets | VM local disk | `data/exports/{courseId}/`, fetched by the cluster |
| Adapters and training runs | Tillicum GPFS | The registry records references, never absolute paths |
| Published adapters (fallback serving tree) | Tillicum GPFS | `serving/{courseId}/{version}/adapter`, read only by the GPU fallback |
| Served fine-tuned models | VM | Ollama models (e.g. `css360d-v1:latest`), built from `~/model_artifacts/{courseId}/{version}/` (GGUF, `Modelfile`, `install-record.json`) |
| Course → Ollama model mapping | VM | `FINETUNED_OLLAMA_MODELS` in `~/.config/aiswe/finetuned.env`, read by `aiswe-finetuned` at start |
| Run id ↔ job id ↔ output dir, undelivered reports | Tillicum GPFS | `training/state/`, machine-local |

Artifact references stored in the database are deliberately **relative**. An
absolute cluster path embeds a home directory and a username, and admin surfaces
display these strings.

---

## Frontend

React 19 + TypeScript, built by Vite. Routing is a single tree in `src/App.tsx`
with three role sections and a block of redirects from older URLs.

- `src/lib/api.ts`, `dbApi.ts`, `adminApi.ts` — the only places that call the
  backend. All paths are relative to `VITE_API_BASE_URL`, which **carries the
  `/api` prefix**; the clients write what comes after it.
- `src/components/ui/` — design-system primitives over CSS custom properties in
  `src/styles/tokens.css`. Colors are in `src/styles/colors/`, one
  file for light and one for dark. Self-hosted Figtree and Bricolage Grotesque.
- `src/context/` — course, session, and comparison-run providers.
  `SessionContext` caches `/api/auth/session` and refreshes on any 401.
- `src/components/auth/RouteGuards.tsx` — navigation guards per role area. The
  chrome and the guards follow the session the backend reported; nothing is
  stored locally that could grant anything.
- `src/lib/authApi.ts`, `inviteApi.ts`, `adminPeopleApi.ts` — the session,
  classroom-code and administration clients, on the same `httpClient.ts` as the
  rest, which sends credentials and the CSRF header.

Professor-facing surfaces never render infrastructure detail: no artifact
references, no Slurm job ids, no service addresses. Admin surfaces do.

---

## Static fixtures

| File | Still used for |
| --- | --- |
| `src/data/comparisonData.json` | Question suggestions on Compare, and backward compatibility for evaluations recorded before live comparison runs |
| `training/heldout_questions.json` | Input to the offline comparison job (`training/compare_inference.py`) |
