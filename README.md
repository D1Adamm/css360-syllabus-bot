# Syllabus Model Lab

A teaching and research project at UW Bothell (School of STEM) for comparing how
four different AI approaches answer questions about a course syllabus.

Students ask one question and see four answers side by side, then rate them. The
ratings are the research data: they show whether retrieval, fine-tuning, or both
actually help a model answer questions about a specific course.

Not an official University of Washington service.

---

## The four approaches

Internally `base`, `rag`, `fineTuned`, and `fineTunedRag`. What everyone sees:

| Shown in the UI | What it is | Runs on |
| --- | --- | --- |
| Base | A base model with no course context at all | Local Ollama |
| RAG | Retrieval: syllabus passages are found and put in the prompt | Local Ollama |
| Fine-Tuned | A LoRA adapter fine-tuned on this course's approved examples | Local Ollama, as a per-course model, via the `aiswe-finetuned` unit (Tillicum GPU as emergency fallback) |
| Fine-Tuned + RAG | The fine-tuned adapter, prompted with retrieved passages | Local Ollama, the same per-course model (Tillicum GPU as emergency fallback) |

All four are real. Nothing is simulated.

The browser issues Base and RAG **sequentially** and the two fine-tuned
requests alongside them. On the VM all four share one CPU, so the backend runs
them through one bounded queue, and the course models are served from a second
Ollama server so they do not unload the base model. The ordering is covered by
tests; capacity, the queue and the load test are in
[classroom-capacity.md](docs/classroom-capacity.md).

---

## Roles and access

Every route is enforced by the backend; the frontend only decides where to send
a browser that is not allowed somewhere.

**Students** never have accounts. An instructor puts the join page
(`aiswe.uwb.edu/join`) and a six-character **class code** on the board; a
student enters the code once and this browser becomes an anonymous
*participant* in that course. The browser remembers every course it joins, so a
returning student goes straight back in, and a second course is simply another
code. No name, email or NetID is asked for or stored — research data references
a random participant id per course and nothing else. Students contribute
example questions, compare four answers, and rate them; they receive the
syllabus itself from their instructor, not here. They see no infrastructure and
no other student's ratings.

**Professors** sign in with an email address and password. Accounts are created
only through single-use invitation links from an administrator, which also
assign courses. A professor sees and manages exactly the courses assigned to
them (or created by them): syllabus, example review, model requests, results,
and the class code. Course management, not ML operations.

**Admins** are created the same way, by invitation from an existing
administrator; the very first one by a command-line bootstrap link. They reach
every course and the technical surface — service health, diagnostics, the
dataset, training, the model registry — plus People (accounts, roles, course
assignments, invitations) and the audit trail.

---

## Architecture

```
Browser (React 19 + TypeScript + Vite)
  │
  │  HTTPS — every path under /api
  ▼
FastAPI  ───────────────►  PostgreSQL          system of record for all
  │                                            application state
  │
  ├──►  Ollama (local)                         Base + RAG generation
  │       llama3.2:3b, nomic-embed-text        and embeddings
  │
  ├──►  local disk                             uploaded syllabi, extracted text,
  │       backend/course_data/                 per-course embedding indexes
  │       backend/data/indexes/
  │
  ├──►  Fine-tuned service (local)             Fine-Tuned + Fine-Tuned + RAG
  │       127.0.0.1:9001 → Ollama              llama3.2:3b + the course's adapter,
  │                                            one Ollama model per course
  │
  └──►  Tillicum GPU cluster
          ├─ training queue          via authenticated outbound HTTPS
          │                          from the cluster back to FastAPI
          └─ fine-tuned inference    emergency fallback only, via an SSH tunnel opened by hand
```

**On the UWB VM:** Nginx, the React build, FastAPI, PostgreSQL, Ollama, the
course artifacts on local disk, and the fine-tuned inference service: each
course's trained adapter runs on the VM's CPU as an Ollama model, so all four
approaches answer without anything outside the VM.

**On Tillicum:** queued QLoRA fine-tuning, which needs a GPU the VM does not
have, and the GPU inference service, kept only as an emergency fallback. Moving
training off Tillicum too is future work, not the intended end state; see
[remaining-work.md](docs/remaining-work.md#6-fine-tuned-inference-without-tillicum).

**Why Tillicum needs a person.** Reaching Tillicum from the VM authenticates to
UW, and UW two-factor is deliberately not automated, stored, or worked around.
So running the training queue, or opening the fallback inference tunnel, starts
with someone running one command in a session they logged into normally.
Everything after that authentication is automatic. Answering questions does not
depend on any of it.

Deeper detail: **[docs/architecture.md](docs/architecture.md)**.

---

## Where data lives

Every table is course-scoped by `courseId` and reached only through FastAPI. The
browser never talks to PostgreSQL, and the cluster never holds a database
connection.

| Table | Holds |
| --- | --- |
| `courses` | Course metadata and syllabus status |
| `starter_seed_generation` | State of the automatic starter-seed job per course |
| `seed_examples` | Example questions, their review state, and their evidence |
| `evaluations` | Student ratings of the four answers |
| `course_models` / `course_model_versions` | The per-course model registry |
| `model_requests` | The professor-facing "I want a model" lifecycle |
| `training_runs` | The queue the cluster claims work from, and what each run reported |
| `serving_sessions` | Whether the Tillicum GPU fallback is serving fine-tuned inference, and until when. The VM-local service records none |
| `users` / `course_memberships` | Professor and admin accounts, and which courses a professor instructs |
| `invitations` | Reusable class codes and single-use professor/admin/reset links (tokens stored hashed) |
| `participants` / `auth_sessions` | Anonymous student identities, and the sessions behind both kinds of cookie |
| `admin_actions` | Audit trail of privileged actions |

Full field-level reference: **[docs/data-model.md](docs/data-model.md)**.

Not in the database — written to local disk by the backend:

| Path | Purpose |
| --- | --- |
| `backend/course_data/{courseId}/original.(pdf\|txt)` | The uploaded file |
| `backend/course_data/{courseId}/syllabus.txt` | Extracted text |
| `backend/data/indexes/{courseId}.json` | That course's embedding index |
| `data/exports/{courseId}/` | Prepared train/validation split for training |

---

## Routes

`/professor/reviews` and `/professor/models` are **redirects** to
`/professor/courses`, not pages — the cross-course hubs were removed from
navigation and their URLs kept so existing links resolve. Old URLs
(`/course/:courseId/*`, `/compare`, `/architecture`, …) redirect too, preserving
query strings; see `src/app/LegacyRedirects.tsx`.

```
/                                        landing: whoever is signed in, or sign-in
/login                                   professor/admin sign-in
/join, /join/:code                       student join page (class code)
/invite/:token                           accept a professor/admin/reset invitation
/forbidden                               signed in, but not here

/                                        a new browser → /join; one remembered course → that course
/student                                 the courses this browser joined, and "Join another course"
/student/course/:courseId                home
/student/course/:courseId/contribute     add an example question
/student/course/:courseId/compare        ask and compare four answers
/student/course/:courseId/evaluate       rate the answers just generated

/professor/courses                       course list
/professor/courses/new                   create a course
/professor/course/:courseId              overview
/professor/course/:courseId/syllabus     current syllabus: view/download the original, replace, extracted text
/professor/course/:courseId/examples     review queue
/professor/course/:courseId/model        course model status, request a model
/professor/course/:courseId/results      aggregate results
/professor/course/:courseId/invite       class code: create, copy, revoke, replace

/admin                                   service health
/admin/courses                           technical course list
/admin/courses/:courseId                 course diagnostics
/admin/courses/:courseId/examples        full dataset + export
/admin/people                            accounts, roles, course assignments, invitations
/admin/training                          dataset prep, training queue, job status
/admin/models                            model registry and published versions
/admin/audit                             privileged-action audit trail
/admin/system                            architecture reference

/styleguide                              design-system reference (dev only)
```

---

## Prerequisites

| Requirement | Needed for | Notes |
| --- | --- | --- |
| Node.js 20+ and npm | Frontend | |
| Python 3.11+ | Backend | 3.13 is what the checked-in venv uses |
| PostgreSQL 14+ | Everything | The backend refuses to start a request without it |
| Ollama | Base + RAG | Not needed if you only work on the UI |

**Optional, and not required for local Base/RAG development:**

- **Tillicum access** — only for training (and the emergency inference
  fallback). Without it, Base and RAG work normally, and on the VM the two
  fine-tuned paths are served by the local `aiswe-finetuned` unit; on a
  developer machine they report that no service is configured.
- **`TRAINING_WORKER_TOKEN`** — only for the training queue API. Leave it unset
  and that router refuses every request with 503, which is the correct behaviour
  for an unconfigured deployment.
- **`qwen3:8b` / `qwen3:4b`** — only for starter-seed generation, which writes
  example questions from an uploaded syllabus. Base and RAG do not use them.

---

## Quick start from a fresh clone

### 1. Frontend dependencies

```bash
npm install
```

### 2. Python environment

```bash
python3 -m venv backend/.venv
```
```bash
backend/.venv/bin/pip install -r backend/requirements.txt
```

### 3. PostgreSQL database and schema

```bash
createdb syllabus_bot
```
```bash
psql syllabus_bot -v ON_ERROR_STOP=1 -f backend/db/schema.sql
```

`schema.sql` is idempotent (`CREATE TABLE IF NOT EXISTS` throughout), so it is
safe to re-run. It creates the current schema in full, including everything the
migrations in `backend/db/migrations/` add — those exist for upgrading a database
that already has data, not for a fresh one.

### 4. Backend configuration

```bash
cp backend/.env.example backend/.env
```

Then set at least `DATABASE_URL`, for example
`postgresql://localhost:5432/syllabus_bot`. Every other value has a working
default. See [backend/README.md](backend/README.md) for what each one does.

### 5. Frontend configuration

```bash
cp .env.example .env.local
```

The one value that matters locally:

```bash
VITE_API_BASE_URL=http://127.0.0.1:8001/api
```

**The `/api` suffix is required.** The frontend clients write paths *below* it —
`dbApi.ts` composes `/db/courses`, `api.ts` composes `/courses/{id}/seeds` — and
only six of the backend's routes (the health and inference routes) have a
root-level alias. Without the suffix,
every persistence request 404s.

### 6. Ollama

```bash
ollama serve
```
```bash
ollama pull llama3.2:3b && ollama pull nomic-embed-text
```

### 7. Run it

```bash
backend/.venv/bin/uvicorn app.main:app --reload --host 127.0.0.1 --port 8001 --app-dir backend
```
```bash
npm run dev
```

### 8. Check it

```bash
curl -s http://127.0.0.1:8001/api/health
```

Expect `{"status":"ok","service":"syllabus-model-lab-backend"}`.

### 9. Create the first administrator

```bash
backend/.venv/bin/python backend/scripts/bootstrap_admin_invite.py --origin http://localhost:5173
```

Open the link it prints (it works once, within an hour), choose an email
address, a name and a password, and you are signed in as an administrator. Then
create a course, upload a syllabus, and — on the course's Invite page — a class
code to try the student flow with.

Working over plain `http://localhost` in Safari? Set `AUTH_COOKIE_SECURE=false`
in `backend/.env`; Chrome and Firefox accept Secure cookies on localhost as is.

---

## Tests

```bash
npm test
```
```bash
npm run lint
```
```bash
npm run build
```
```bash
backend/.venv/bin/python -m pytest backend/tests -q
```
```bash
backend/.venv/bin/python -m pytest training scripts -q
```

Run the backend suite and the training suite **separately**, or with
`backend/tests` first. `training/inference_service/app.py` shadows the backend
`app` package if the cluster paths are collected first.

No test needs a GPU, a database, a network, or Ollama. The backend suite fails
closed if a test tries to reach any of them — see
`backend/tests/test_test_isolation.py` for why that barrier exists.

---

## Project structure

```
.
├── backend/
│   ├── app/                  # FastAPI routes, repositories, RAG, seed generation
│   │   └── auth/             # principals, sessions, tokens, passwords, guards
│   ├── db/schema.sql         # Full current schema; migrations/ upgrades old ones
│   ├── scripts/              # Operational and one-off maintenance scripts
│   └── tests/
├── docs/                     # Architecture, data model, operations, roadmap
├── evaluation/               # Research benchmarks: question sets, runners, committed results
├── scripts/
│   ├── lib/                  # Shared stdlib-only helpers for cluster scripts
│   ├── aiswe_finetuned.sh             # VM-local fine-tuned unit: install, check, set-mapping, restart
│   ├── install_finetuned_adapter.py   # adapter → GGUF → versioned Ollama model on the VM
│   ├── verify_finetuned_production.py # end-to-end production check
│   ├── register_course_model.py       # manual registration (recovery only)
│   ├── report_model_published.py      # publication reporting
│   └── *_finetuned_tunnel.sh          # UWB VM side of the Tillicum inference tunnel (fallback)
├── src/                      # React application
│   ├── app/                  # Route tree and legacy redirects
│   ├── components/ui/        # Design-system primitives
│   ├── lib/                  # API clients, error mapping, route builders
│   ├── pages/{student,professor,admin}/
│   └── types/
└── training/                 # Training on Tillicum, plus fine-tuned serving
    ├── inference_service/    # ollama_service.py (VM, current); app.py (Tillicum GPU, fallback)
    ├── run_training_queue.sh # The one command an operator runs
    └── *.slurm               # Job scripts
```

---

## Current limitations

- **A student's identity is this browser.** Clearing cookies or switching
  devices starts a new anonymous participant; there is no recovery, by design,
  because nothing identifying is stored to recover with. A browser remembers up
  to 20 courses.
- **Password reset is administrator-issued.** There is no mail path, so a
  forgotten professor password means asking an administrator for a one-time
  reset link.
- **A newly trained adapter reaches the VM by hand, on purpose.** Fine-tuned
  answers on the VM come from Ollama models built from GGUF-converted adapters;
  a new version is not served until someone runs
  `scripts/install_finetuned_adapter.py`, maps it with
  `scripts/aiswe_finetuned.sh set-mapping`, and activates it in Admin →
  Models (which refuses a version the VM cannot serve). Serving a model is a
  decision, not a side effect of training.
- **Syllabus artifacts and indexes are local disk only**, so the backend is not
  horizontally scalable as written.
- The archived Firebase snapshot is retained deliberately; nothing deletes it.

What is genuinely unfinished, and what is deliberately out of scope:
**[docs/remaining-work.md](docs/remaining-work.md)**.

---

## Privacy and ethics

- Contributed questions and evaluations are stored in PostgreSQL, scoped by
  `courseId`.
- **The application stores no student identity.** A student is a random
  participant id bound to one course, created when a class code is entered; it
  never collects a name, email, NetID or account, and a student in two courses
  is two unrelated participants — even in one browser, which simply holds both. This is a statement about the application
  database only — it is not a claim about Nginx access logs, systemd journals,
  or anything else the host records.
- **Professors and administrators are stored normally** (email, display name,
  a scrypt password hash) and their privileged actions are audited.
- Avoid entering sensitive personal information into contributed questions or
  evaluation notes. Nothing redacts them.
- Model outputs can be wrong. Use the syllabus and instructor judgment as the
  authority, not an answer from any of the four approaches.
- Evaluation ratings are subjective classroom observations, not ground-truth
  labels.

---

## Where to go next

| Document | For |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | How a request flows, and how courses stay isolated |
| [docs/workflows.md](docs/workflows.md) | The four workflows — VM inference, Tillicum inference, Tillicum training, VM CPU training — and how far each is verified |
| [docs/data-model.md](docs/data-model.md) | Every table and API record, field by field |
| [docs/tillicum-operations.md](docs/tillicum-operations.md) | Operator runbook: training, publication, retries, secrets, the inference fallback |
| [docs/deployment.md](docs/deployment.md) | Deploying to the UWB VM, including installing and serving fine-tuned models |
| [docs/classroom-gpu-mode.md](docs/classroom-gpu-mode.md) | Classroom GPU mode: serving a class from a Tillicum GPU, and the automatic failback to the VM |
| [docs/classroom-gpu-runbook.md](docs/classroom-gpu-runbook.md) | The class-day checklist: before, during, after, emergencies |
| [docs/classroom-preparation.md](docs/classroom-preparation.md) | Preparing the four answers to chosen course questions before class, and the answer cache behind it (off by default; live on the VM since 2026-12-25, with automatic preparation off) |
| [docs/remaining-work.md](docs/remaining-work.md) | What is actually unfinished |
| [docs/verification-history.md](docs/verification-history.md) | What has been proven against production |
| [backend/README.md](backend/README.md) | Backend setup and API groups |
| [training/README.md](training/README.md) | QLoRA training on Tillicum |
| [training/inference_service/README.md](training/inference_service/README.md) | The per-course inference service |

## History

This application previously stored course data in Firebase Realtime Database. It
no longer does: PostgreSQL is the only live database, and neither the frontend,
the backend, nor the training worker needs Firebase configuration to start. The
historical snapshot reader (`backend/app/firebase_snapshot.py`) and the one-time
importer (`backend/scripts/import_firebase_snapshot.py`) are kept so the
migration can be replayed or audited. Nothing in the running system reaches them.
