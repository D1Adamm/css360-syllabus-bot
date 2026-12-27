# Verification history

Concrete evidence that the training and serving workflow works end to end, from
the production run that first exercised all of it.

This is a **historical record**, not a runbook. It names specific courses, runs,
Slurm jobs, and nodes because that is what makes it evidence. For instructions
to follow, use [Update the site](../guides/update-the-site.md) and
[tillicum-operations.md](../tillicum-operations.md), which are written with
placeholders.

The serving observations before "VM-local fine-tuned serving" were made on the
Tillicum GPU service, which is now only the emergency fallback. The VM path
enforces the same properties (an unmapped course is a 409; version resolution
is the backend's and did not change), but they were not re-observed separately.

The value of keeping it: the next person to change any of this should know which
properties were observed against real hardware rather than merely designed and
unit-tested.

---

## Serving, and course isolation

- A course with a published `v1` answered from its own adapter, and the response
  echoed back its own `courseId` and `modelVersion`.
- A second course, with **no** published adapter, received a **409** — not an
  answer, and not the first course's adapter. Course isolation holds at the
  serving boundary, not only in the database.

## Automatic dataset transfer

- The cluster worker downloaded the prepared dataset from the UWB backend over
  its existing worker token. No `rsync`, and no second interactive
  authentication.
- Integrity checking confirmed **42 approved / 37 train / 5 validation** against
  the checksums in `manifest.json`.

## Dataset-derived Slurm wall clock

- The run was submitted with a **1-hour** wall clock derived from the dataset
  size, rather than the flat 8 hours that had been requested previously for a
  run that took under a minute.

## Infrastructure failure, reported automatically

- A GPU preflight failure occurred on a node whose device had gone:

  ```text
  Failed to get device handle for GPU 0
  nvidia-smi: No devices were found
  ```

- The failure callback reached UWB on its own: the training run went `failed`,
  the model request went `failed`, and `failureStage` was recorded as
  `preflight`. Nothing had to be noticed by a person first.
- **Retry training** queued a replacement run. The retired run kept its state,
  its job id, and its place in the course's history — no history was rewritten to
  produce the replacement.

## Successful training and completion callback

- Slurm job **265323** completed **15/15** optimizer steps with
  `trainingLengthSatisfied = true`.
- It ran on compute node **g002** and delivered its completion callback
  **directly** to `aiswe.uwb.edu`, leaving nothing in `training/state/pending/`.

  This is why the documentation says compute-node outbound HTTPS is *observed
  working* rather than *unknown*. It is one node on one day, not a property of
  the cluster — the persist-to-GPFS fallback remains mandatory.

## Automatic model registration

- `v2` registered automatically from the completion callback.
  `scripts/register_course_model.py` was not run.
- The existing `v1` was untouched: still registered, still `ready`, and still the
  published version.

## Registered is not published

- With `currentVersion = v2`, `v2` `ready` / `offline`, and `v1`
  `ready` / `online`, inference continued resolving **`v1`**.
- This is the case that had previously been an outage: before the fix, the
  backend asked the cluster for `v2`, the cluster held only `v1`, and every
  fine-tuned request for the course failed.

## Publication switches serving without a restart

- Publishing `v2` moved it to `online` and `v1` to `offline`.
- The **already-running** inference service returned `modelVersion = v2` on the
  next request. No GPU job restart, no re-allocation.

---

## VM-local fine-tuned serving, 2026-09-22

Observed on `aiswe` after the tracked `aiswe-finetuned` unit replaced the
hand-written one (checkout `265a64d` plus the installer fix that followed).

- The unit was migrated live: `install`, three `set-mapping` calls, `check`,
  `restart`. Port 9001 changed owner from the old process to the new one with
  no tunnel involved; lingering was already on.
- `scripts/verify_finetuned_production.py` passed **28 of 28** checks as an
  administrator: unit enabled and active, a python process on 9001, all three
  mapped Ollama models present, `/health` ok with every mapped version
  servable, direct `/generate` for CSS 350 v2, CSS 360 v2 and CSS 360 v3 with
  the requested course and version echoed, and through the backend
  Fine-Tuned, Fine-Tuned + RAG, Base and RAG for both courses.
- The published adapters are the run artifacts: on Tillicum,
  `serving/css-350-spring-2026-n3h9/v2` hashes `773761a1…08fd`, identical to
  run `20260827T205338Z-full`, and `serving/css-360-winter-2026-a7rp/v2`
  hashes `8466d16e…7d59`, identical to run `20260905T040428Z-full`; both
  `current.json` pointers name those runs.
- `scripts/finetuned_latency_probe.py` at its defaults (20 requests, both
  courses, both fine-tuned modes, concurrency 1 and 2; `FINETUNED_KEEP_ALIVE`
  30m) recorded, in seconds:

  | Course | Mode | First | c=1 median / p95 | c=2 median / p95 / max |
  | --- | --- | --- | --- | --- |
  | CSS 350 | Fine-Tuned | 7.1 | 2.1 / 2.3 | 2.9 / 3.8 / 3.8 |
  | CSS 350 | Fine-Tuned + RAG | 12.4 | 3.8 / 3.9 | 6.1 / 8.0 / 8.0 |
  | CSS 360 | Fine-Tuned | 7.2 | 1.9 / 1.9 | 2.8 / 3.8 / 3.8 |
  | CSS 360 | Fine-Tuned + RAG | 10.6 | 4.0 / 4.3 | 7.0 / 8.7 / 8.7 |

  No failures, no timeouts. The first request of each cell pays the model
  load; concurrency 2 roughly doubles the median, which is the serialised
  Ollama path queueing as expected. Two students asking at once wait under
  ten seconds for a grounded answer.
- **Reboot.** `sudo reboot` at 12:03 PDT with nobody logged in afterward
  until the check itself. Ollama (system unit) was active; `aiswe-backend`
  entered active at 12:03:34 and `aiswe-finetuned` at 12:03:38, from
  lingering alone; port 9001 was owned by the new python process (pid 2737)
  with no `ssh` forward; `verify_finetuned_production.py` passed 28 of 28
  again. The first CSS 350 generation after boot took 25 s (model load), the
  rest 7 to 14 s. No Tillicum allocation, tunnel, Duo prompt or laptop was
  involved at any point. `journalctl --user` reports no journal on this VM,
  so the unit's preflight lines are not readable after the fact;
  `aiswe_finetuned.sh logs` falls back to the system journal's view.

## CSS 360D and CSS 360E on the VM

Recorded 2026-10-01. The first Fall 2026 courses, and the first with course ids
outside the legacy `css-360-…` form.

| Course | Course id | Version | Ollama model |
| --- | --- | --- | --- |
| CSS 360D | `css360d-fall-2026-q0ne` | `v1` | `css360d-v1:latest` |
| CSS 360E | `css360e-autumn-2026-c08m` | `v1` | `css360e-v1:latest` |

- Both are served on `aiswe` by the VM-local `aiswe-finetuned` unit on
  `127.0.0.1:9001`. No Tillicum inference tunnel was open; Tillicum was used
  for the QLoRA training runs only.
- Both courses passed `scripts/verify_finetuned_production.py` with **25 of 25**
  checks, including direct generation and, through the backend, Fine-Tuned,
  Fine-Tuned + RAG, Base and RAG.
- A browser Compare smoke test succeeded.
- After explicit activation was deployed, both `v1` versions were activated
  from Admin → Models (each checked against the VM's `/health` first) and
  re-verified at **25 of 25**. The `current_version` fallback was removed only
  after that.
- Installing them surfaced two installer bugs, fixed before the install
  completed: the GGUF filename re-derived a legacy short course label and
  refused the new ids even with `--tag` (merge `74a4711`), and the converter's
  venv interpreter was resolved to `/usr/bin/python3.12`, losing the venv's
  `transformers` (merge `6dadd09`). The conversion also needed
  `--base-model-path` to the locally cached base snapshot; with only
  `--base-model-id`, the converter tried to reach Hugging Face.

## Production VM configuration, 2026-10-31

Recorded 2026-10-31 from a read-only inspection of `aiswe.uwb.edu` (checkout at
`211f6e9`). Audit finding B3 had noted that the backend unit and the Nginx site
are not in the repository, so the assumptions the code makes about them had
never been checked. They hold.

- **One uvicorn worker.** `~/.config/systemd/user/aiswe-backend.service` is a
  user unit, enabled, `Restart=always`, `WantedBy=default.target`:

  ```ini
  [Service]
  Type=simple
  WorkingDirectory=~/css360-syllabus-bot/backend
  EnvironmentFile=~/css360-syllabus-bot/backend/.env
  ExecStart=~/css360-syllabus-bot/backend/.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8001
  Restart=always
  RestartSec=5
  ```

  No `--workers`, no proxy flags, so uvicorn's defaults apply
  (`--proxy-headers` on, `--forwarded-allow-ips 127.0.0.1`). uvicorn 0.52.0,
  Python 3.12.13, FastAPI 0.141.1, Starlette 1.3.1. Lingering is on; every unit
  came back after the 2026-10-15 reboot.
- **Nginx 1.26.3**, `/etc/nginx/conf.d/aiswe.conf`, `location /api/`:
  `client_max_body_size 11m`, `proxy_pass http://127.0.0.1:8001`,
  `proxy_http_version 1.1`, `Host`, `X-Real-IP`, `X-Forwarded-For` and
  `X-Forwarded-Proto` forwarded, `proxy_read_timeout 300`,
  `proxy_connect_timeout 60`. No `proxy_intercept_errors`, so the backend's
  JSON refusals reach browsers and the Tillicum worker. `try_files $uri $uri/
  /index.html` for the SPA. The TLS listener has no `http2`, so the browser's
  six-connections-per-origin limit stands. The same server also proxies
  `/ftlab/` to another application on `:3001`, which is not part of this
  project.
- **Two Ollama servers**, both 0.32.5, one model store: `ollama` on `:11434`
  with no `OLLAMA_*` overrides; `ollama-finetuned` on `:11435` identical to
  `training/inference_service/ollama-finetuned.service` plus the main unit's
  `Environment="PATH=…"` line. Both enabled and running.
- **`aiswe-finetuned`** identical to the rendered template. `finetuned.env`
  (mode 600) has `OLLAMA_BASE_URL=http://127.0.0.1:11435`,
  `FINETUNED_KEEP_ALIVE=30m` and mappings for CSS 350 v2, CSS 360 v2 and v3,
  CSS 360D v1 and CSS 360E v1. `/health` answered in 16 ms with `ollamaUrl`
  `http://127.0.0.1:11435`; `aiswe_finetuned.sh check` was PASS on every line.
- **`backend/.env`**: `FINETUNED_SERVICE_URL=http://127.0.0.1:9001`,
  `FINETUNED_SERVICE_TIMEOUT_SECONDS=120`, `AUTO_STARTER_SEED_GENERATION=false`,
  `OLLAMA_TIMEOUT_SECONDS=60`, `APP_PUBLIC_ORIGIN=https://aiswe.uwb.edu`;
  `GENERATION_*` unset, so the code defaults (1 / 160 / 150) apply, which fit
  the 300 s timeout. Two things to tidy, neither affecting students:
  `CORS_ALLOWED_ORIGINS` still listed the Vite dev origins (the CSRF allow-list
  also includes `APP_PUBLIC_ORIGIN`, so the site works), and the file was mode
  644.
- **Classroom GPU mode**: mode file `vm` since 2026-10-02; the failback timer
  enabled and firing every 15 s, both units identical to the templates; no
  fallback marker, no tunnel, port 9001 owned by `aiswe-finetuned`.
- **Backend journal, 14 days**: no `busy` refusal, four abandoned requests,
  longest queue wait 32 s, no restart since the reboot.

One defect surfaced. `scripts/status_finetuned_tunnel.sh` reported the healthy
service as "Fine-Tuned unavailable" because it, and the last step of
`scripts/start_finetuned_tunnel.sh`, probed `/api/fine-tuned/health` without
the administrator session that route has required since 2026-09-04. The start
script would therefore have failed and rolled the emergency fallback back.
Both scripts now check the tunnel's `/health`, the backend's `/api/health` and
`FINETUNED_SERVICE_URL` in `backend/.env` instead, and say that the backend's
route is for Admin → Models; `training/test_finetuned_fallback_scripts.py`
runs them against a backend that answers that route with 401. The emergency
fallback itself was not exercised during this verification.

## Deployment of 568a480, 2026-10-31

The first deployment after the 2026-10-27 audit: `main` at `568a480` (merge of
`ef7b7c7`), carrying the B1 and B2 fixes, the emergency-fallback script repair
and the documentation corrections. GitHub, the VM and Tillicum were all at
`568a480` afterwards.

Order followed on the VM: pre-checks (`211f6e9`, two untracked local files, VM
mode, no class); backups of the untracked files, both env files, the mode file,
the user units, the state directory, the Nginx site, the Ollama units and a
database dump; `git fetch` and review of the 27 incoming paths; `git pull
--ff-only`; `chmod 600 backend/.env`; the backend and training/scripts suites
on the VM (1785 and 631 passed); one restart of `aiswe-backend`; verification.
No frontend rebuild, migration, dependency change or fine-tuned-service restart
was needed. Tillicum: `git pull --ff-only`, the worker tests, and
`./training/run_training_queue.sh --once --dry-run`.

Results, as recorded by the operator:

- `scripts/verify_finetuned_production.py --course css360d-fall-2026-q0ne
  --course css360e-autumn-2026-c08m` passed **31 of 31** checks.
- All four conditions answered for CSS 360D and CSS 360E, each from its own
  model.
- The Tillicum worker tests and the dry run passed against the upgraded backend.
- `status_finetuned_tunnel.sh` reports the VM-local service available; before
  the repair it said "unavailable" beside a healthy service.

Not exercised: the emergency fallback itself and classroom GPU mode, both of
which need a Tillicum allocation. Whether the optional `backend/.env` edits
offered for this deployment (the site origin in `CORS_ALLOWED_ORIGINS`,
explicit `GENERATION_*` lines) were applied is not recorded here; none of the
checks above depends on them.

## What was not run

Neither `scripts/sync_training_data_to_tillicum.sh` nor
`scripts/register_course_model.py` was used at any point. Both remain in the
repository as recovery and debugging tools; neither is part of the normal path.
