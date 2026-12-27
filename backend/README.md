# Backend

FastAPI application: course and syllabus management, retrieval, seed generation,
the model registry, and the training queue the Tillicum cluster claims work from.

PostgreSQL is the system of record. The browser never reaches it directly, and
neither does the cluster.

For the whole picture, see [Architecture](../docs/architecture.md).

To set it up on your computer, follow the
[root README](../README.md#run-it-on-your-computer). To put it on a server, see
[Set up a server](../docs/guides/set-up-a-server.md).

---

## Configuration

Read from `backend/.env` at startup by `app/config.py`. `.env.example` explains
every setting; these are the main ones.

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | **yes** | The only database the application uses |
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | yes | Base and RAG generation |
| `STARTER_EMBED_MODEL` | yes | Embeddings for retrieval |
| `CORS_ALLOWED_ORIGINS` | yes | Origins the browser may call from |
| `SEED_GENERATION_MODEL`, `STARTER_*` | for starter seeds | The job that drafts examples from a syllabus |
| `TRAINING_WORKER_TOKEN` | for training | Shared secret for `/api/training-queue`. **Unset ⇒ that router refuses every request with 503**, which is deliberate: an unconfigured deployment must not be an unauthenticated queue |
| `FINETUNED_SERVICE_URL` | for fine-tuned paths | `http://127.0.0.1:9001`: the local Ollama-backed service (`training/inference_service/ollama_service.py`), or the Tillicum tunnel's local end when that fallback is in use. Unset ⇒ those two approaches report unavailable; Base and RAG are unaffected |
| `CSS360_BENCHMARK_ENABLED`, `CSS360_BENCHMARK_TOKEN`, `CSS360_BENCHMARK_SERVICE_URL` | for the research benchmark only | All three, or `/api/research/css360/benchmark/*` answers 404. The token (≥ 32 characters) is a credential of its own; the URL is the benchmark-only service on `127.0.0.1:9002`, never the production fine-tuned service. Set with `scripts/css360_benchmark_env.py --enable` / `--disable`, which writes each key once however often it runs. Limits: `CSS360_BENCHMARK_CONDITION_TIMEOUT_SECONDS`, `_MAX_CONCURRENT`, `_REQUESTS_PER_MINUTE` |
| `APP_ENV` | no | `production` on the VM. `test` disables env-file loading entirely; `development` also serves `/docs` |
| `APP_PUBLIC_ORIGIN` | recommended | The site origin, for the bootstrap script's printed link and as a CSRF origin |
| `AUTH_COOKIE_SECURE`, `AUTH_*` lifetimes | no | Session cookie and invitation settings; safe defaults, documented in `.env.example` |
| `ANSWER_CACHE_ENABLED`, `ANSWER_MEMORY_MINUTES`, `CLASSROOM_*` | no | Answers cached before class, and answers remembered during it; see [classroom-preparation.md](../docs/classroom-preparation.md#settings) |
| `GENERATION_SAME_SERVER_CONCURRENCY` | no | Answers one model server writes side by side. Default `1`. Raise it only together with `OLLAMA_NUM_PARALLEL` on both Ollama servers and `FINETUNED_MAX_CONCURRENCY`; see [classroom-capacity.md](../docs/classroom-capacity.md#two-answers-at-once) |
| `GENERATION_MAX_CONCURRENCY`, `GENERATION_MAX_WAITING`, `GENERATION_QUEUE_TIMEOUT_SECONDS` | no | The line of waiting questions. Defaults `1`, `160`, `150`. The timeout plus 120 s has to stay under Nginx's `proxy_read_timeout 300` |
| `FINETUNED_READINESS_CHECK_SECONDS` | no | How often the backend checks that every course's model can really be served, and logs a WARNING when one can't. Default `300`; `0` turns it off |

Never set `TEST_DATABASE_URL` on a deployed host. It is the only DSN a test
process may connect to.

---

## Database changes

`db/schema.sql` builds a new database in full and is safe to run again.
`db/migrations/` upgrades one that already has data. Every migration only adds
things and can be run twice; `tests/test_schema_files.py` checks both.

| Migration | Adds |
| --- | --- |
| `001_training_provenance_and_serving.sql` | Training provenance columns and `serving_sessions` |
| `002_auth_identity.sql` | `users`, `course_memberships`, `invitations`, `invitation_course_grants`, `participants`, `auth_sessions`, `admin_actions`; nullable `participant_id` on `evaluations` and `seed_examples`; `created_by` on `courses`. No existing row changes value |
| `003_evaluation_provenance_and_dataset_pinning.sql` | Nullable `responses` JSONB on `evaluations` (the four answers a rating was made against, with model, version and engine), an index on `evaluations (course_id, participant_id, run_id)` for the one-rating-per-run check, and nullable `dataset_sha256` on `training_runs` (the prepared files a queued run is pinned to). No existing row changes value; older rows simply carry NULL |
| `004_classroom_answer_cache.sql` | Three new tables for classroom preparation ([classroom-preparation.md](../docs/classroom-preparation.md)): `classroom_questions` (which course questions staff selected), `answer_cache` (one stored answer per course, approach, question and configuration) and `classroom_preparation` (how a course's last preparation run ended). No existing table or row changes. Applied to production 2026-12-25 |
| `005_check_questions.sql` | Nullable `check_questions` JSONB on `courses`: the questions a new model version is checked with on the Model page. No existing row changes value; NULL means the starting questions |

A schema change needs both: a new numbered migration, and the same change in
`schema.sql`.

---

## API groups

Every route is under `/api`, because Nginx forwards only
`location /api/`.

| Group | Prefix | Purpose |
| --- | --- | --- |
| Health | `/api/health` | Reports that the API is responding. Does not probe Ollama or the database |
| Inference | `/api/base-model/…`, `/api/rag/…`, `/api/fine-tuned/…`, `/api/fine-tuned-rag/…` | The four comparison approaches. All require `courseId` |
| Model testing | `/api/model-testing/generate`, `/api/model-testing/pair` | An administrator's answer from an explicitly named model version — Fine-Tuned, Fine-Tuned + RAG, or RAG as the control — for comparing a registered version against the one a course serves; `pair` answers one retrieval and one prompt with both the base model and a version. The same retrieval, prompting and client as the classroom routes; reads the registry and writes nothing. Administrators only |
| Research benchmark | `/api/research/css360/benchmark/pair`, `/api/research/css360/benchmark/standalone` | `research_benchmark_routes.py`. The CSS 360 controlled benchmark: one question, one retrieval and one grounded prompt (or the bare question), answered by the base model and the fixed experiment adapters through the benchmark-only inference service, every answer labelled from `evaluation/model_lineage.json`. **404 unless enabled and configured**; a bearer token, not a session; no database. See `../docs/css360-benchmark-endpoint.md` |
| Syllabus | `/api/courses/{courseId}/syllabus…`, `/chunks` | Upload, extract, chunk, embed; read extracted text and chunk metadata |
| Seeds | `/api/courses/{courseId}/seeds…` | Generation, validation, review, quality checks, approved export, train/validation split |
| Persistence | `/api/db/…` | `db_routes.py`. Courses, seeds, evaluations, model registry, model requests, training runs, serving session. What the browser reads and writes |
| Sessions | `/api/auth/…` | `auth_routes.py`. Sign-in for professors and administrators, classroom-code join for anonymous students, invitation preview and acceptance, sign-out |
| Administration | `/api/admin/…` | `admin_routes.py`. Accounts, roles, course memberships, professor and admin invitations, reset links, the audit trail. Administrators only |
| Classroom codes | `/api/courses/{courseId}/student-invites…` | `student_invite_routes.py`. Create, replace, list and revoke a course's codes. Course staff only |
| Training queue | `/api/training-queue/…` | `training_queue_routes.py`. **The cluster's API, not the browser's.** Claim a run, download its dataset, report submission/failure/completion, register a version, report a publication, record a serving session. Authenticated with `X-Training-Worker-Token` |

Every browser route requires a session, and every route declares which one in
its signature (`app/auth/dependencies.py`): a participant of the course in the
path, its staff, an administrator, or any signed-in user. `tests/route_classification.py`
lists every route with its class, and the suite fails if a route is mounted
without one. The worker token is a separate credential that reaches the queue
endpoints and nothing else — no cookie reaches the queue, and the token reaches
no browser route.
The research benchmark's bearer token is a third credential with the same
shape of rule: it reaches the two benchmark routes and nothing else, no cookie
reaches them, and while the feature is off they do not exist.

---

## Local artifacts

Written to disk, not to the database, and not reproducible from it:

| Path | Contents |
| --- | --- |
| `course_data/{courseId}/original.(pdf\|txt)` | The uploaded file |
| `course_data/{courseId}/syllabus.txt` | Extracted text |
| `data/indexes/{courseId}.json` | That course's embedding index |
| `data/indexes/{courseId}.facts.json` | Extracted-fact cache |
| `../data/exports/{courseId}/` | Prepared train/validation split, fetched by the cluster |

All gitignored. Because one process owns them, the backend cannot currently run
as more than one instance.

### Rebuilding a course index

```bash
.venv/bin/python -m app.reindex_course --course-id <courseId>
```

Rebuilds `data/indexes/{courseId}.json` from the extracted `syllabus.txt` with
the current chunker, embeds every chunk through Ollama, invalidates the cached
fact inventory, and writes the new chunk count to `courses.chunk_count` so the
course record and the index file report the same number. `--all` does every
local course; `--dry-run` shows the proposed sections without writing or
calling Ollama.

```bash
.venv/bin/python -m app.reindex_course --course-id <courseId> --sync-record
```

Copies the chunk count of the index file that already exists into the course
record, with no embedding and no cache invalidation. This is the repair for a
course whose record still shows the count from its original upload after an
earlier rebuild — the admin course page flags exactly that case.

### The fact inventory

`POST /api/courses/{courseId}/facts/inventory` builds or reuses the cached fact
inventory. A rebuild runs every batch of the syllabus through the local model
on the CPU and can take an hour for a long syllabus, so the request has two
modes: the default waits, for scripts; `{"wait": false}` answers at once with
the cached inventory, or `202 {"status": "building"}` after starting the build
in the background, or `503` once if the build failed. The admin page uses the
second mode and polls. Concurrent callers share one build per course.

---

## Tests

```bash
.venv/bin/python -m pytest tests -q
```

No test needs a database, a network, Ollama, or a GPU, and the suite fails closed
if one tries to reach them:

- **HTTP** to any non-local host raises, naming the URL.
- **PostgreSQL** — under pytest, `backend/.env` is not read at all and
  `DATABASE_URL` is ignored even when set. Only `TEST_DATABASE_URL` can supply a
  DSN, and nothing in a deployment sets it.
- **`TRAINING_WORKER_TOKEN`** is removed, so the queue router refuses with 503
  unless a test configures one deliberately.
- **The test client is an administrator** by default, through a dependency
  override, so route tests written before authentication existed keep
  exercising their handlers. Tests of authentication itself carry
  `pytestmark = pytest.mark.auth` and drive the real session resolver.

One file is opt-in: `tests/test_integration_postgres.py` runs the identity SQL
against a real database when `TEST_DATABASE_URL` names a throwaway one with
`db/schema.sql` applied, and is skipped otherwise.

That barrier exists because it was once absent: `env -u DATABASE_URL pytest`
reached the production database anyway, because `app.db` reloaded `backend/.env`
precisely when the variable was missing. See `tests/test_test_isolation.py`.

Run the backend suite separately from `training/` and `scripts/`, or first —
`training/inference_service/app.py` shadows the `app` package otherwise.

---

## Scripts

| Script | Purpose |
| --- | --- |
| `scripts/bootstrap_admin_invite.py` | Mint the first administrator invitation (single-use, one hour). Refuses while an administrator exists |
| `scripts/prepare_qlora_dataset.py` | Export approved seeds and prepare the train/validation split for one course |
| `scripts/export_approved_seeds.py` | Approved-only JSONL export |
| `scripts/reconcile_starter_generation.py` | Repair starter-seed job state after an interrupted run |
| `scripts/run_fact_inventory.py` | Diagnostic: what facts were extracted from a syllabus |
| `scripts/import_firebase_snapshot.py` | **Historical.** One-time import from the pre-PostgreSQL Firebase snapshot. Nothing in the running system calls it |

The diagnostics write JSON and log files beside themselves; those outputs are
gitignored and have no readers other than a person.
