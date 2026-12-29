# Tillicum operations

The details behind training on Tillicum and the emergency fallback. To train a
model, follow [Train a model](guides/train-a-model.md); come here when you need
to know why something works the way it does, or what happens when it fails.

Two facts shape everything here. Tillicum is reached by an interactive login
with UW two-factor, and nothing in this repository automates, stores, or works
around that. And Tillicum is not on the application database's network, so
everything the cluster does to application state it does over HTTPS to
`aiswe.uwb.edu`, authenticated with a shared worker token that reaches the queue
endpoints and nothing else.

Everything after the login is meant to be one command.

What Tillicum is for now: **queued QLoRA training**, a **legacy publication
report** (activation on the course's Model page is the normal way to choose which
version a course serves), and an **emergency inference fallback**. Answering a student's question does not touch it — fine-tuned
inference runs on the UWB VM
([the service README](../training/inference_service/README.md)). Moving training
off Tillicum as well is future work
([remaining-work.md](remaining-work.md#6-fine-tuned-inference-without-tillicum)).

---

## Training: the normal flow

An administrator queues a run from the course's Model page, using whichever
of the two controls applies:

| Course state | Control | What it does |
| --- | --- | --- |
| Request `preparing`, data prepared, no active run | **Queue training** | The first run for a course. |
| Request `ready` or `failed`, no active run | **Train new version** | Another run for a course that already finished one. Every earlier run and registered version is kept. |
| A failed run, one stuck in `submitted`/`training` and silent for 6 h, an expired claim, or a waiting run a worker put back or whose data changed | **Retry training** | Disaster recovery. Retires that run and queues a replacement. |

**Train new version** and **Retry training** are not interchangeable. Retry
*retires* the run a course is waiting on — using it on a run that succeeded
would rewrite a good result as `failed` to get a side effect. Retraining
supersedes nothing.

**Train new version** prepares the data again first, from every example approved
at that moment, and queues the run for exactly that data. Its dialog says how
many are approved now and how many the last model was trained from; at least 30
must be approved. **Retry training** uses the data as it is prepared now and
re-exports nothing, unless that data changed under a waiting run.

A queued run is pinned to the exact files it was queued with, so changing them
would make the cluster refuse it. While a run is waiting, **Re-prepare training
data**, **Rebuild dataset** and **Prepare training split** therefore ask first,
and then prepare the data and replace the waiting run together. Cancelling
changes nothing. If the files changed under a waiting run anyway (a preparation
that failed half-way, or two administrators at once) the page says so, and
Retry training prepares the data again and replaces the run.

Then paste the one line the Model page shows, or do the same by hand:

```bash
ssh $USER@tillicum.hyak.uw.edu           # UW password + Duo, by hand
cd /gpfs/projects/simswe/$USER/css360-syllabus-bot
git pull origin main
./training/run_training_queue.sh --once
```

That one command:

1. delivers any completion reports and trained models earlier jobs could not send
2. re-reports any submission the backend never acknowledged
3. claims one queued run
4. **downloads that run's prepared dataset from the backend**, unless the copy
   on disk already matches it byte for byte
5. verifies checksums, counts, and the training configuration
6. refuses to submit a second job for a run that already has one
7. submits through `start_qlora_training.sh`
8. records the submission — locally first, then to the backend

The Slurm job then reports its own completion, and a successful full run
registers its model version automatically. Nothing else is required.

### How the model gets to the class server

After its completion is accepted, the job sends the two adapter files to the
backend over the same HTTPS address and worker token
(`scripts/lib/model_sender.py`), in 4 MiB pieces with checksums. A broken
connection continues from the last piece that arrived. The backend
(`backend/app/model_delivery.py`):

1. takes files only for the version that run registered, and only one the class
   is not using;
2. checks sizes and checksums, and that the files are what they claim to be;
3. waits until no student is waiting for an answer;
4. runs `scripts/install_finetuned_adapter.py` and `aiswe_finetuned.sh
   set-mapping` at low priority. The base model is the one in the version record;
5. waits until the Fine-Tuned service offers the version, then starts **Check
   the answers**.

It never gives a version to the class. Files and progress are in
`~/model_artifacts/<courseId>/<version>/` (`delivery.json` says how far it got),
and a backend restart carries on from there.

To see what would happen without touching anything:

```bash
./training/run_training_queue.sh --once --dry-run
```

`--dry-run` claims nothing, writes nothing, downloads nothing, and never spawns
the launcher. It does ask the backend to *describe* the dataset, which is the
difference between "there is a queued run" and "there is a queued run that could
actually be trained right now".

### What is no longer needed

The `rsync` step is gone. `scripts/sync_training_data_to_tillicum.sh` still
works and is kept as a debugging tool, but the normal path does not use it: the
worker fetches the dataset over the credential it already holds, in the same
direction as every other call it makes.

Manual `register_course_model.py` is gone from the normal path too. It remains
the recovery tool for registering an artifact by hand.

---

## Inference: the Tillicum fallback

> **Classroom GPU mode is a different thing.** Serving a whole class (all four
> conditions) from a Tillicum GPU uses the same serving job
> (`start_finetuned_service.sh`) but its own switch and tunnel
> (`scripts/classroom_gpu_mode.sh`, `127.0.0.1:9101`), with automatic failback
> to the VM. See [classroom-gpu-mode.md](classroom-gpu-mode.md) and the
> [class-day steps](guides/get-ready-for-class.md#for-a-big-class-use-a-graphics-card-for-the-day). The `start_finetuned_tunnel.sh` step
> below is for the fine-tuned-only emergency fallback, not for classroom GPU mode.

**This is not the normal path.** Fine-Tuned and Fine-Tuned + RAG are served on
the UWB VM by the `aiswe-finetuned` user unit through the VM's own Ollama, with
no Tillicum allocation, tunnel, Duo prompt or open terminal; see
[the service README](../training/inference_service/README.md). The GPU service
below is kept for emergencies — the VM's Ollama is broken, or an adapter has
not been converted yet — and it claims the same `127.0.0.1:9001`, so the local
unit must be stopped first and started again afterwards.

To use the fallback:

```bash
ssh $USER@tillicum.hyak.uw.edu           # UW password + Duo, by hand
cd /gpfs/projects/simswe/$USER/css360-syllabus-bot
./training/start_finetuned_service.sh    # one hour, the most the debug QOS allows
```

Then, on the application VM:

```bash
ssh <you>@aiswe.uwb.edu                  # UW password + Duo, by hand
cd ~/css360-syllabus-bot
./scripts/start_finetuned_tunnel.sh --from-backend --stop-local   # takes 127.0.0.1:9001 from aiswe-finetuned, restores it if this fails
```

`--from-backend` looks the compute node up from the session Tillicum recorded,
instead of the operator reading a hostname off one machine and typing it into
another. It reads `TRAINING_API_BASE_URL` and `TRAINING_WORKER_TOKEN` from
`backend/.env` — the file the backend service already loads — so no `source` or
export is needed; a variable already in the environment takes precedence.

The script ends by checking what it can without an administrator session: the
backend answers `/api/health`, `backend/.env` names the tunnel, and the tunnel
answers `/health`. The backend's own `/api/fine-tuned/health` needs an
administrator session (`status_finetuned_tunnel.sh` says so instead of probing
it), so confirm the switch end to end from the course's Model page.

**Session length is bounded by the QOS, not by preference.** `serve.slurm` runs
under `debug`, which caps a job at one hour, and that is the default. Asking for
more is refused before submission with the reason — Slurm would otherwise accept
a two-hour job and leave it `PENDING` forever with
`QOSMaxWallDurationPerJobLimit`, which looks like a busy cluster rather than a
request that can never be satisfied. That cost a session. For a longer sitting,
submit under a QOS that permits it:

```bash
SERVICE_QOS=normal ./training/start_finetuned_service.sh --hours 3
```

Re-running the command extends nothing: an active session is reused. Start a
fresh one after it expires.

Status and stop:

```bash
# Tillicum
./training/status_finetuned_service.sh
./training/stop_finetuned_service.sh

# UWB VM
./scripts/status_finetuned_tunnel.sh
./scripts/stop_finetuned_tunnel.sh       # closes the tunnel, restores aiswe-finetuned and checks its courses
```

### What the scripts do for you

`--stop-local` stops `aiswe-finetuned` through `aiswe_finetuned.sh stop
--for-fallback`, which records the stop and the course/version pairs the
service could serve (`~/.local/state/css360-syllabus-bot/ft-fallback-local.env`).
If the tunnel start then fails (Duo cancelled, the node never healthy, the
backend restart failing), it closes the tunnel it opened and restores the unit
before exiting. `stop_finetuned_tunnel.sh` closes the tunnel and runs
`aiswe_finetuned.sh restore`: start the unit, then require every recorded pair
to be servable again, or every mapped pair when there is no record. The record
is removed only then, so a failed restore can be re-run (`aiswe_finetuned.sh
restore`). It also restores a unit that is enabled but stopped with no record
(the older manual `aiswe_finetuned.sh stop`); `--keep-local-stopped` opts out.

Neither script needs an administrator session. `start_finetuned_tunnel.sh`
ends by checking what it can without one: the backend answers `/api/health`,
`backend/.env` names the tunnel as `FINETUNED_SERVICE_URL`, and the tunnel
still answers `/health`. The backend's own `/api/fine-tuned/health` has
required an administrator session since the authorization work (2026-09-04);
until 2026-10-31 both scripts still probed it bare, so a correct fallback
start failed at its last step and undid itself, and `status` reported a
healthy service as unavailable. The authenticated end-to-end check is
the course's Model page, which calls that route.

The two never compete for the port: `start_finetuned_tunnel.sh` refuses while
`aiswe-finetuned` is active unless given `--stop-local`, `aiswe_finetuned.sh
start` (and the unit's own preflight) refuses while the tunnel owns it, and
`stop_finetuned_tunnel.sh` starts nothing while a tunnel it could not close
still holds it. `./scripts/aiswe_finetuned.sh status` and `classroom_gpu_mode.sh
status` warn when the unit is stopped and no tunnel holds the port. The unit
stays enabled through a fallback, so a reboot returns the VM to local serving.

Classroom GPU mode is not this fallback and never stops `aiswe-finetuned`: it
tunnels on `:9101`, and the VM service stays up as the failback target.

### Why the fallback needs a person, and the normal path does not

The tunnel is opened **from** the UWB VM **to** Tillicum, and opening it
authenticates to UW. Duo is not automated, bypassed, or stored anywhere, so that
SSH is a person at a keyboard, and a session that ends when the Slurm job does.
That is exactly why it is the fallback: ordinary student use runs on the VM's
own unit, which needs none of it, survives logout, and comes back after a
reboot.

---

## Per-course serving

Training is per course, so publication is too. Publishing does two things: it
records in PostgreSQL which version a course serves (`deployment = online`),
which is what the VM-local service is asked for, and it copies the adapter into
the GPU fallback's serving tree:

```text
<SERVING_ROOT>/<courseId>/<version>/adapter/   the PEFT adapter
<SERVING_ROOT>/<courseId>/current.json         which version is current
```

**Normally, activate instead.** Installing and mapping a version makes it *servable*; the backend still sends
the course's *active* (published) version. Install and map first, restart,
then press **Give to class** for that version on the course's **Model** page and confirm.
Activation asks the fine-tuned service's `/health` first and refuses (nothing
written) unless it lists that exact course and version, so the wrong order
fails safely. Rollback is the same button on the earlier version, which must
still be mapped. Each activation is recorded in the audit trail.

A course with no activated version has no fine-tuned answers: there is no
fallback to the newest registered version. A course's first trained version
therefore serves nothing until it is installed, mapped and activated.

Publishing from here is the legacy path. Its report is checked against the
fine-tuned service exactly as activation is, so install and map the version on
the VM first: a version the VM does not map is refused, nothing is written, the
previously published version keeps serving, and `promote_qlora_adapter.sh`
exits 3 saying so. Classroom GPU mode still needs it, because the copy it makes
is what the GPU service loads.

Publishing an adapter for a course:

```bash
./training/promote_qlora_adapter.sh \
  --course <courseId> --version <version> \
  /gpfs/projects/simswe/$USER/training_outputs/qlora-runs/<courseId>/<run>-full/adapter
```

A version is written once. Re-publishing over an existing version is refused,
because a registered model version refers to that directory by reference and
replacing it in place would make the record describe something else.

### Registered is not published, and inference follows published

| Fact | Where | Meaning |
| --- | --- | --- |
| `status = ready` | `course_model_versions` | A usable adapter exists somewhere. |
| `deployment = online` | `course_model_versions` | This version has been published. **Inference resolves this one** — the backend asks the VM-local service for it (or the fallback, which loads it from the serving tree). |
| `current_version` | `course_models` | The newest registered version — what a professor is shown. |
| `current.json` | `<SERVING_ROOT>/<courseId>/` | The cluster's own record of the same publication, used by the GPU fallback when a request arrives without a version. |

Training a new version makes it `ready` and moves `current_version`. It does not
move what answers questions: publishing is what changes the answer, and
`promote_qlora_adapter.sh` reports it to the backend **after** the copy has
landed and been validated.

Without that split, training a new version took the old one offline: the backend
started asking for `v2`, the cluster only had `v1`, and every fine-tuned request
for that course failed until `v2` was published.

A course with no published (activated) version has no fine-tuned answers;
there is no fallback to `current_version`.

The rest of this section describes the **GPU fallback** service. It loads the
base model once and attaches one adapter per course on top of it, choosing per
request. A LoRA adapter here is ~47 MB against a ~2.5 GB
4-bit base, so a second course costs a rounding error of GPU memory rather than
a second allocation. `MAX_LOADED_ADAPTERS` (default 4) bounds how many stay
resident.

**Adapter format.** Training writes `adapter_config.json` and
`adapter_model.safetensors` via PEFT's `save_pretrained`. That is exactly what
the fallback's `PeftModel.load_adapter` reads, with no conversion. The VM path
is different: `scripts/install_finetuned_adapter.py` converts the same adapter
to a LoRA GGUF for Ollama.

**Course isolation** is enforced in four places:

1. Every `/generate` request names its course. There is no default.
2. The adapter path is built from a validated course id and version.
3. Adapter selection and generation happen together under one lock, because
   FastAPI runs sync handlers concurrently and an interleaving would answer one
   course's question with another's weights.
4. The response echoes the course it used, and the backend discards a response
   whose course does not match what it asked for.

---

## When a node is unhealthy

GPU device failures happen. In one session a node repeatedly failed its
preflight:

```text
Failed to get device handle for GPU 0
nvidia-smi: No devices were found
```

The workflow handled it correctly on its own — the job failed at preflight, the
failure callback marked the run `failed` with `failureStage = preflight`, the
model request went `failed`, and **Retry training** queued a replacement that
trained successfully. Nothing was lost and no history was rewritten.

What the workaround exposed is that an operator sometimes needs to keep one
submission off one node *right now*:

```bash
./training/start_finetuned_service.sh --exclude-node g018
```
```bash
./training/run_training_queue.sh --once --exclude-node g018
```

Both accept the flag repeatedly, or a comma-separated list. It is passed
straight through as `sbatch --exclude=`.

**This is temporary troubleshooting and nothing else.** No node is named
anywhere in this repository, the default is no exclusions, and nothing is
remembered between runs — Hyak repairs nodes, and Slurm has to be free to
schedule one the moment it is healthy again. A test in
`training/test_finetuned_deploy_helpers.py` fails if a node name is ever
hardcoded into an `--exclude=`.

To default it for one shell only:

```bash
export TRAINING_EXCLUDE_NODES=g018     # training
export SERVICE_EXCLUDE_NODES=g018      # serving
```

If a node is failing repeatedly, report it to Hyak. Excluding it is a way to get
through the afternoon, not a fix.

---

## Slurm resource policy

The CSS 350 full run requested 8 hours and used 48 seconds. An 8-hour request
queues behind everything the scheduler can fit in front of it, so the habit cost
wall-clock latency on every run of every size.

Wall clock is now computed from the dataset:

```text
steps   = ceil(train_examples / effective_batch) * epochs
seconds = 30 minutes overhead + 20 seconds per step
request = clamp(seconds, 1 hour, 8 hours)
```

The per-step constant is about nine times the measured 2.3 s/step. The overhead
term covers what does not scale with data: a cold Hugging Face download, a slow
shared filesystem, a busy node, per-epoch checkpoint writes.

| train examples | optimizer steps | requested |
| -------------- | --------------- | --------- |
| 37 (CSS 350)   | 15              | 01:00:00  |
| 200            | 75              | 01:00:00  |
| 800            | 300             | 02:00:00  |
| 2000           | 750             | 04:40:00  |
| 5000           | 1875            | 08:00:00 (capped) |

Smoke runs keep a fixed `00:45:00` under the debug QOS: they execute three
optimizer steps, so their cost is overhead and nothing else.

A run pinned at the ceiling says so in the launcher output. Raise it
deliberately for a genuinely large course:

```bash
QLORA_MAX_WALLTIME=16:00:00 ./training/run_training_queue.sh --once
```

The runtime estimator and `runtime-report.json` are unchanged; this policy
decides what to *request*, and the report still records what was *used*.

---

## Outage and retry behaviour

Every cluster→backend operation is built to survive the backend being briefly
unreachable, because it has been.

| When it fails | What happens |
| --- | --- |
| Backend down during claim | Nothing was claimed. Re-run the command. |
| `sbatch` succeeded, `/submitted` lost | The local run record has the job id. The next run re-reports it and never submits a second job. |
| Backend down when training ends | The completion and the model's place on disk are under `training/state/pending/`. The next run delivers both. |
| Connection lost while the model is being sent | The job tries again twice. After that the next run continues from the last piece that arrived. |
| Response lost after the backend committed | The retried callback finds the version the first delivery created and reuses it. No v2. |
| Duplicate callback | Idempotent, by run id, enforced by a unique index as well as by a read. |
| Operator re-runs the worker | Safe. A run with a job id is never submitted again. |
| Login session drops mid-job | The Slurm job is unaffected. Its completion is reported by the job itself. |
| Run was superseded by an admin retry | The callback is refused with 409 and dropped locally, so it is not replayed forever. |
| Publication report refused (the fine-tuned service cannot serve the version, or it is not registered and ready) | Final. 404/409 is dropped locally, not queued; `promote_qlora_adapter.sh` exits 3 and the previously published version keeps serving. Install and map the version on the VM, then activate it or re-run the report. |
| Worker callback for a run that already finished | Refused with 409 and marked reported locally. A `succeeded` or `failed` run is never moved back to `submitted`, `queued` or `training`. |

The cluster's own record lives in `training/state/`:

```text
training/state/runs/<runId>.json          runId -> Slurm jobId -> output dir
training/state/pending/<runId>-completed.json   not yet accepted by UWB
training/state/pending/<runId>-model.json       trained model not yet sent
```

Both are gitignored and machine-local. Losing them costs reconciliation
information, not data.

---

## Output retention

Every full run writes per-epoch checkpoints. A checkpoint of a quantised 3B
model with optimizer state dwarfs the 47 MB adapter anyone actually wants, so
after a term most of `training_outputs/` is checkpoints for adapters that
already exist.

```bash
./training/cleanup_training_outputs.sh            # print the plan, delete nothing
./training/cleanup_training_outputs.sh --apply    # act on it, after typing DELETE
```

Dry run by default. It will only ever propose:

- `<run>/checkpoints/` from **completed** full runs
- whole **smoke** run directories

It will never propose, whatever else is true:

- anything under `serving/` — the published adapters the GPU fallback loads
- any `adapter/` directory, or `adapter-backups/`
- a run a published `current.json` says a served adapter came from
- a run the cluster still owes the application a report for
- a run with no `runtime-report.json` — still going, or died

Each path is re-checked against those rules immediately before deletion rather
than trusted from the printed plan.

Nothing is deleted automatically, and nothing in this pass deleted anything.

---

## Secrets

| Secret | Where it lives | Notes |
| --- | --- | --- |
| `TRAINING_WORKER_TOKEN` | `backend/.env` on the VM, `.env.local` on Tillicum | Shared secret. Reaches the queue endpoints only; it is not a database credential and cannot be used as one. Through them it can send model files for a version it registered, which are checked and installed but never given to a class. |
| Browser session cookies | The browser, and `auth_sessions` (hashed) | Professor/admin and anonymous student sessions. They reach the browser routes only; no cookie reaches the queue, and the worker token reaches nothing but the queue. |
| Hugging Face token | `/gpfs/projects/simswe/$USER/huggingface/token` | Never in the repository. |
| UW password, Duo | Nowhere | Never stored, never automated. |
| SSH keys | `~/.ssh`, untouched | No script in this repository reads or writes them. |

### What a compute node can and cannot read

Stated precisely, because two different things are easy to conflate.

**The token does not travel through the scheduler.** `start_qlora_training.sh`
submits with `env -u TRAINING_WORKER_TOKEN sbatch …`, so it is absent from the
environment Slurm propagates to the job.

**The training job can still read it, and does.** The completion callback is
authenticated — `/completed` requires the worker token like every other queue
route — so the job needs it. It obtains it at runtime by reading `.env.local`
from the shared project filesystem, through the same `load_env_file` the login
node uses.

So the protection is the **file mode**, not the absence of the value. That is
acceptable for this Option-A baseline: anyone who can read `.env.local` on
`/gpfs/projects/simswe` already has the cluster account that can submit jobs as
you. But it has to be stated as what it is, and the file has to be locked down:

```bash
chmod 600 /gpfs/projects/simswe/$USER/css360-syllabus-bot/.env.local
```

The worker warns on stderr when that file is group- or world-readable, naming
the path and the mode and never the value.

**When compute nodes have no outbound HTTPS**, nothing breaks and no design
changes. `report_training_result.py` writes its payload to
`training/state/pending/` on GPFS *before* attempting to send, exits 0 when the
send fails, and the next `./training/run_training_queue.sh --once` on the login
node delivers it. The token is still required for that delivery; it is simply
used from the login node instead.

The dataset-download endpoint serves `manifest.json` verbatim, and that file
records absolute paths on the VM. Those paths were already going to the cluster
in the `rsync` this replaced, the route requires the worker token, and no
browser-facing route serves it.

To rotate the token:

1. `openssl rand -hex 32`
2. set `TRAINING_WORKER_TOKEN` in `backend/.env` on the VM
3. restart `aiswe-backend`
4. set the same value in `.env.local` on Tillicum
5. verify with `./training/run_training_queue.sh --once --dry-run`

Between steps 3 and 4 the worker gets 401s and does nothing else. No state is
lost; a run stays queued.

---

## Updating the cluster checkout

The steps are in [Update the site](guides/update-the-site.md#update-tillicum).
Pull Tillicum the same day as the backend: an older worker treats the backend's
newer 409 refusals as outages and keeps a refused publication report pending
until it is updated. The first time, also create the serving folder:

```bash
mkdir -p /gpfs/projects/simswe/$USER/training_outputs/serving
```

### Compute-node connectivity: observed working, fallback still required

This was an open question. It is not any more.

A real training job finished on a compute node and reported its own completion
straight to `aiswe.uwb.edu` — the run went `succeeded`, the model request went
`ready`, and a new version registered, with **no file left in
`training/state/pending/`**. Direct callbacks work. (Details:
[verification-history.md](history/verification-history.md).)

That is one observation on one node, not a property of the cluster. Nodes,
routing and firewall policy differ and change, and the backend can be down for
reasons that have nothing to do with the compute node. **The persist-to-GPFS
fallback stays, permanently.** Every report is written to
`training/state/pending/` *before* the send is attempted, so the difference
between the two cases is only how quickly the application finds out.

To check it again on some other node:

```bash
srun --account=simswe --qos=debug --time=00:05:00 --pty curl -sS -o /dev/null -w '%{http_code}\n' --max-time 10 https://aiswe.uwb.edu/api/health
```

`200` means callbacks land the moment a job ends. Anything else means they wait
for the next `./training/run_training_queue.sh --once`. No code changes either
way — this is diagnostic only.

---

## Verifying a change, in two stages

Deliberately two stages. Running training and inference together for the first
time means a failure could be in either, and the two have completely different
causes.

Concrete evidence from the production run that first exercised all of this is in
[verification-history.md](history/verification-history.md).

### Stage A — serve a model the course already has

If a course already has a registered version, per-course serving can be proven
against it without spending another GPU allocation. Serving is on the UWB VM,
and so is the activation.

On the UWB VM, install and map the version (see
[Train a model](guides/train-a-model.md#install-it-by-hand)), then:

```bash
./scripts/aiswe_finetuned.sh restart && ./scripts/aiswe_finetuned.sh check
```

Then press **Give to class** on the course's Model page. (The legacy alternative is publishing
it from Tillicum with `promote_qlora_adapter.sh`.)

Back on the VM, check every condition for that course through the backend as
an administrator. The direct and backend generations must echo the course and
the version you published:

```bash
AISWE_VERIFY_PASSWORD='<admin password>' backend/.venv/bin/python scripts/verify_finetuned_production.py --admin-email <admin email> --course <courseId>
```

Then prove isolation — a course the VM does not map must be refused, not
quietly answered by another course's model:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:9001/generate -H 'Content-Type: application/json' -d '{"courseId":"<unmapped-courseId>","modelVersion":"v1","question":"When does the course meet?"}'
```

Expect **409**. (The backend's own generation routes need a signed-in session,
so the classroom-path checks go through the verifier above rather than bare
`curl`.)

### Stage B — the automated training lifecycle

Only after Stage A works, and only once the course has an activated version —
the course's Model page shows "Active vN". If it shows "No activated version", the
course has no fine-tuned answers yet; activate the version it should serve
first, so students are answered while the new one trains.

1. The course's Model page: **Prepare training data**, then **Queue training** (or
   **Train new version** for a course that has already finished a run).
2. Tillicum: `./training/run_training_queue.sh --once --dry-run` — expect the
   train/validation counts, either `already matches` or `would download`, and a
   dataset-derived wall clock.
3. Tillicum: `./training/run_training_queue.sh --once` — expect a Slurm job id
   and `trainingRun.state=submitted`. No rsync, no second Duo prompt.
4. `squeue -u $USER` — the job's `TIME_LIMIT` reflects the dataset size, not a
   flat 8 hours.
5. When it finishes, the course's **Model** page: `succeeded`, full optimizer-step
   count, measured GPU hours, and a registered model version.

**The new version is the next unused one**, not `v1`, for any course that already
has a version. Nothing overwrites an existing version.

**And the previously published version keeps serving** while the new one is
`ready` / `offline`. Check it with the verifier from Stage A: the backend
generations still name the published version even though the registry's
current version has moved. Then install and map the new version on the VM
(keeping the old mapping), restart, and press **Give to class** on the course's Model page.

Re-run the verifier. It now names the new version, and the old one remains
registered and `ready` with `deployment: offline`.

Neither `sync_training_data_to_tillicum.sh` nor `register_course_model.py` is run
at any point.

---

## Test isolation

Running the backend tests on the VM must not reach the production database.
`env -u DATABASE_URL pytest` was **not** enough — `app.db` reloaded
`backend/.env` precisely because the variable was missing, and a route test
using a real course id rewrote that course's row.

The barrier is now structural. Under `APP_ENV=test`, or whenever pytest is
imported at all:

- `backend/.env` is not read
- `DATABASE_URL` is ignored even when set
- only `TEST_DATABASE_URL` can supply a DSN, and nothing in a deployment sets it

So this is safe on the VM:

```bash
cd ~/css360-syllabus-bot && backend/.venv/bin/python -m pytest backend/tests -q
```

and so is the form that caused the incident. See
`backend/tests/test_test_isolation.py`.
