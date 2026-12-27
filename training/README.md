# Per-course QLoRA training (Tillicum)

Fine-tunes **LoRA adapters only** on top of `meta-llama/Llama-3.2-3B-Instruct`,
using the **approved** examples of one course, exported to
`data/exports/<courseId>/`.

Training is per course throughout. Every job, output directory, adapter, and
registered version is keyed by `courseId`; nothing here is specific to any one
course.

This is the **canonical** training workflow, and Tillicum is where it runs
today — not where it is meant to stay: moving training off Tillicum is future
work ([remaining-work.md](../docs/remaining-work.md#6-fine-tuned-inference-without-tillicum)).
Inference is separate and already runs on the UWB VM (see
[docs/deployment.md](../docs/deployment.md#fine-tuned-inference-on-the-vm)
and `training/inference_service/README.md`). The full operational reference is
[docs/tillicum-operations.md](../docs/tillicum-operations.md).

Exports are **gitignored**, and no longer need to be synced by hand: the queue
worker downloads a run's prepared dataset from the backend over the credential
it already holds. `scripts/sync_training_data_to_tillicum.sh` is kept as a
debugging tool and is not part of the normal path.

## The short version

```bash
# Tillicum, after SSH + Duo
./training/run_training_queue.sh --once
```

That claims one queued run, fetches its dataset, submits it, and records the
submission. The Slurm job reports its own completion, and a successful full run
registers its model version automatically.

---

## Canonical workflow

### A) Machine with backend / PostgreSQL access (local or UWB VM)

```bash
cd backend
.venv/bin/python scripts/prepare_qlora_dataset.py css-360-winter-2026-a7rp
```

The sync step that used to follow is gone. An administrator can do the same
thing from the course's Model page (**Start training** prepares
the data and queues the run), and the worker fetches the result itself.

`prepare_qlora_dataset.py` calls the existing approved-export + train/validation
split logic (it does not reimplement them). The split now also records SHA-256
checksums of `train.jsonl` and `validation.jsonl` into `manifest.json`, which is
what the cluster verifies each transferred file against.

Required files after prepare:

- `data/exports/<courseId>/train.jsonl`
- `data/exports/<courseId>/validation.jsonl`
- `data/exports/<courseId>/manifest.json`

### B) Tillicum — train

```bash
cd /gpfs/projects/simswe/$USER/css360-syllabus-bot
git pull

./training/start_qlora_training.sh --course css-360-winter-2026-a7rp --smoke
./training/status_qlora_training.sh

# Only after smoke looks good — explicit second command:
./training/start_qlora_training.sh --course css-360-winter-2026-a7rp --full
```

Smoke and full are **never** chained automatically.

Automation writes versioned outputs under:

```text
/gpfs/projects/simswe/$USER/training_outputs/qlora-runs/<courseId>/<runId>-{smoke|full}/
```

including `adapter/`. This does **not** overwrite any published adapter.

### B2) Tillicum — the training queue

**This is the normal path.** An administrator queues a run from the web
application instead of trying to launch one through a backend. The run is a row
in the PostgreSQL `training_runs` table, keyed `(course_id, run_id)`, and it
waits there. Nothing about it reaches the cluster until someone runs the queue
**in a normal interactive session** — the usual login and two-factor prompt.
Nothing here bypasses that.

The cluster reaches the queue through the backend's `/api/training-queue`
endpoints over outbound HTTPS, authenticated with `TRAINING_WORKER_TOKEN`. It
never holds a database connection.

```bash
cd /gpfs/projects/simswe/$USER/css360-syllabus-bot
./training/run_training_queue.sh --once --dry-run   # read only
./training/run_training_queue.sh --once             # claims one run
```

What it does:

- delivers any completion reports earlier jobs could not send
- re-reports any submission the backend never acknowledged, rather than
  submitting a second job for work already running
- finds the oldest queued (or expired-lease) run and claims exactly one, with a
  time-limited lease, using a conditional write so two runners can never hold
  the same run
- **downloads that run's prepared dataset from the backend**, unless the local
  copy already matches it byte for byte
- validates the course id, the checksums, and the counts using the same helpers
  `start_qlora_training.sh` uses
- submits through `start_qlora_training.sh`, and records the submission locally
  before reporting it

- **reports the result when the job ends** — the Slurm job itself calls back with
  the outcome, and a successful full run registers its model version
  automatically

It never calls `sbatch` itself and never publishes an adapter. `--dry-run` claims
nothing, writes nothing, and downloads nothing.

It needs `TRAINING_API_BASE_URL` and `TRAINING_WORKER_TOKEN` in the environment
or `.env.local`, and outbound HTTPS. Nothing else — in particular it needs no
database credentials and opens no database connection.

The queue lives in PostgreSQL on the UWB VM, in `training_runs`, and this worker
reaches it through the backend's `/api/training-queue` endpoints. A claim is one
POST; the backend selects a single eligible row `FOR UPDATE SKIP LOCKED` and
stamps the lease in the same transaction, so two runners cannot take the same
run. The transaction ends there — training happens long after it has committed,
which is why the claim carries an expiry: a runner that dies mid-job releases
nothing, and the lease expiring is what lets the work be picked up again.

```bash
export TRAINING_API_BASE_URL=https://aiswe.uwb.edu
export TRAINING_WORKER_TOKEN=…   # same value as the backend's
```

### C) Explicit publication (legacy; activation is the normal path)

Registering a model and serving it are separate decisions. A finished run
registers a version automatically with `status = ready` and
`deployment = offline`. The normal way to make it the version students get is
to install and map it on the VM (section D) and press **Give to class** on the course's
Model page, which checks the VM first. Publishing from Tillicum is the legacy
alternative: it copies the adapter into the GPU fallback's serving tree and
reports the version as the one the course serves (`deployment = online`). That
report is checked against the fine-tuned service exactly as activation is, so
install and map the version on the VM first: otherwise the report is refused,
nothing is written, the previously published version keeps serving, and the
script exits 3 saying so.

```bash
./training/promote_qlora_adapter.sh \
  --course css-350-spring-2026-n3h9 --version v1 \
  /gpfs/projects/simswe/$USER/training_outputs/qlora-runs/<courseId>/<runId>-full/adapter
```

Per course and per version:

```text
/gpfs/projects/simswe/$USER/training_outputs/serving/<courseId>/<version>/adapter
/gpfs/projects/simswe/$USER/training_outputs/serving/<courseId>/current.json
```

The legacy course-agnostic path (`training_outputs/css-360-qlora/adapter`) still
works when `--course` is omitted, but the per-course service does not read it:
that path has no course in it, so publishing one course used to replace whatever
every other course was being served with.

Publication does **not** start or restart anything; the next fine-tuned
request simply asks for the newly published version.

### D) Serving (separate, and on the VM)

Production inference runs on the UWB VM, not on Tillicum: convert the adapter
and build its Ollama model with `scripts/install_finetuned_adapter.py`, map it
with `scripts/aiswe_finetuned.sh set-mapping`, restart the `aiswe-finetuned`
unit. On the VM pass `--base-model-path` (the local Hugging Face snapshot) and,
for course ids outside the legacy `css-360-…` form, `--tag`. See
[docs/deployment.md](../docs/deployment.md#installing-a-completed-adapter).

The Tillicum GPU service is the emergency fallback only:

```bash
./training/start_finetuned_service.sh
./training/status_finetuned_service.sh
./training/stop_finetuned_service.sh
# on aiswe.uwb.edu (stops aiswe-finetuned for the fallback; stop_finetuned_tunnel.sh restores it):
./scripts/start_finetuned_tunnel.sh --from-backend --stop-local
```

See `training/inference_service/README.md` and
[docs/tillicum-operations.md](../docs/tillicum-operations.md).

### E) Reclaiming disk (dry run first)

```bash
./training/cleanup_training_outputs.sh            # prints a plan, deletes nothing
./training/cleanup_training_outputs.sh --apply
```

Only checkpoints of completed full runs and whole smoke runs are ever proposed.
Published adapters, registered artifacts, and runs still owing a report to the
application are never touched.

---

## Environment (Tillicum)

Preferred venv order (smoke / train / compare Slurm):

1. `training/.venv` if present  
2. `/gpfs/projects/simswe/$USER/venvs/qlora`  

Jobs fail immediately if neither exists.

Hugging Face paths used by Slurm:

```bash
export HF_HOME=/gpfs/projects/simswe/$USER/huggingface
export HF_HUB_CACHE=$HF_HOME/hub
export HF_TOKEN_PATH=$HF_HOME/token
```

Place a non-empty HF token at `$HF_TOKEN_PATH` before submitting jobs.
Llama 3.2 Instruct requires HF access + license acceptance.

---

## Slurm scripts (advanced)

Normal training must go through:

```bash
./training/start_qlora_training.sh --course <courseId> --smoke|--full
```

That helper always exports a **versioned** `TRAINING_OUTPUT_DIR` under
`.../training_outputs/qlora-runs/...`, chooses the wall clock from the dataset
size rather than requesting a flat 8 hours, and passes `QUEUE_RUN_ID` into the
job so the job can report its own completion.

`training/train.slurm` and `training/smoke.slurm` **require** `TRAINING_OUTPUT_DIR`.
Raw `sbatch training/train.slurm` / `sbatch training/smoke.slurm` without it fails
immediately (before training). They also refuse any path under the live tree
`.../training_outputs/css-360-qlora/`.

Only `./training/promote_qlora_adapter.sh` writes a published adapter.

Compare (read-only evaluation against an adapter) may still be submitted as:

```bash
sbatch training/compare.slurm
```

Environment variables:

| Variable | Purpose |
| --- | --- |
| `TRAIN_FILE` / `VAL_FILE` | Train/validation JSONL paths |
| `TRAINING_OUTPUT_DIR` | **Required** for smoke/full; versioned output root (`adapter/` underneath) |
| `QUEUE_RUN_ID` | PostgreSQL run the job reports its completion against. Empty for a hand-launched job, which simply sends no callback. |
| `QLORA_WALLTIME` | Override the computed `--time` for one submission |
| `QLORA_MAX_WALLTIME` | Raise the 8-hour cap for a genuinely large course |
| `ADAPTER_PATH` | Compare job adapter to **read** (default: live path) |
| `COMPARISON_OUTPUT_DIR` | Compare job outputs |

---

## CPU training on the UWB VM (no Tillicum)

**Status: experimental.** This path is driven by hand, is not used by the
training queue, and nothing in production depends on it. It has produced one
artifact so far, the `css360-cpu-v3-test:latest` model mapped on the VM as
CSS 360 `v3` (a test adapter for a course that is not in class), and no
complete cycle from a CPU run through registration to an activated version
serving students has been recorded in
[docs/verification-history.md](../docs/verification-history.md). The VM also
holds an untracked local script, `train_cpu_qlora_experiment.py`, in this
directory, from the 2026-09-08 experiment described in
[docs/css360-model-evolution.md](../docs/css360-model-evolution.md); it is not
in the repository and a `git pull` never touches it. The long-term goal of
making VM training independently usable is tracked in
[docs/workflows.md](../docs/workflows.md#4-vm-cpu-training-experimental) and
[docs/remaining-work.md](../docs/remaining-work.md#6-fine-tuned-inference-without-tillicum).

The same recipe can run on the VM's own CPU. It is the same trainer, the same
`train.jsonl` / `validation.jsonl` split, the same chat formatting, the same
LoRA (`r=8`, `alpha=16`, `dropout=0.05`, the seven Llama attention/MLP
targets) and the same 4-bit NF4 quantization with double quantization. What
differs is only what a machine with no GPU forces: float32 compute
(`bnb_4bit_compute_dtype=float32`), no fp16/bf16 autocast, batch size 1
(gradient accumulation 8 is unchanged, so the effective batch is still 8),
and no CUDA at all.

CPU mode is selected only by an explicit flag. `train_qlora.py --cpu` never
looks for a GPU and leaves one alone if it exists; without `--cpu` the trainer
still requires CUDA exactly as before. Neither mode falls back to the other.

Prerequisites on the VM:

- a venv with the CPU stack at `~/cpu-training-venv` (override with
  `CPU_TRAINING_VENV`): CPU PyTorch, transformers, datasets, accelerate, peft,
  trl, bitsandbytes 0.50 or later (its CPU backend is what makes NF4 work);
- access to the gated base model: `huggingface-cli login` inside that venv, or
  a copy already in the Hugging Face cache;
- the course's prepared split under `data/exports/<courseId>/`
  (`backend/.venv/bin/python scripts/prepare_qlora_dataset.py <courseId>`, or
  the course's Model page).

```bash
# on the VM, from the repository root
./training/start_cpu_qlora_training.sh --course css-360-winter-2026-a7rp --smoke
tail -f training/logs/cpu-smoke-<runId>.log      # ends with the full-run estimate

# only after the smoke run looks right — an explicit second command:
./training/start_cpu_qlora_training.sh --course css-360-winter-2026-a7rp --full
```

The launcher validates the course and export with the same helpers the
cluster launcher uses, runs the trainer detached with `nohup` (a dropped SSH
session does not kill it; `--foreground` runs it inline), and writes a
versioned directory with the cluster's layout:

```text
$HOME/training_outputs/qlora-runs/<courseId>/<runId>-{smoke|full}/
  adapter/  tokenizer/  checkpoints/  run-meta.env
  resolved_config.json  runtime-report.json
  training_metrics.json  evaluation_metrics.json
```

`resolved_config.json` records `device`, `compute_dtype`, `cpu_threads`, the
quantization and the LoRA targets. `runtime-report.json` records model load,
training, evaluation and total seconds, seconds per optimizer step, peak
resident memory (`peakRssBytes`, also after model load), the torch thread
count and the library versions the run used. `gpuCount` is 0 and GPU hours
are null. The relative reference `qlora-runs/<courseId>/<runId>-full` is the
same string a cluster run would have produced.

`--threads N` (default: every core) caps torch's threads; the backend and
Ollama share the VM's 8 cores with training, so leave some free during
class. The measured cost is about 22 seconds per example pass at these
sequence lengths, which is close to an hour of training for the 48-example
CSS 360 split (144 example passes over 3 epochs) and roughly 10 minutes for a
smoke run. The smoke run's own estimate is the authoritative number.

Nothing is registered, promoted or served automatically. After a full run:

```bash
backend/.venv/bin/python scripts/register_course_model.py \
  --course-id <courseId> --base-model meta-llama/Llama-3.2-3B-Instruct \
  --training-examples <trainCount> \
  --artifact-ref qlora-runs/<courseId>/<runId>-full/adapter \
  --status ready --deployment offline
```

then install it into the VM's Ollama with `scripts/install_finetuned_adapter.py`
(conversion, versioned tag, verification) and map it with
`scripts/aiswe_finetuned.sh set-mapping`. The training queue worker still
targets Tillicum; a CPU run is launched by hand.

Tests for this path (no ML stack needed): `pytest training` runs
`training/test_train_qlora_cpu_mode.py` and the launcher/helper tests in
`training/test_qlora_training_helpers.py`.

## Default training settings

- Model: `meta-llama/Llama-3.2-3B-Instruct` (4-bit NF4)
- LoRA: `r=8`, `alpha=16`, `dropout=0.05`, `bias=none`, Llama attn/MLP targets
- Max length 2048, LR `2e-4`, 3 epochs, batch 1, grad accum 8 (effective batch 8)
- Warmup ratio 0.1, weight decay 0.01, seed 360
- Eval + save each epoch, bf16 when supported, gradient checkpointing on
- Loss on the answer only: `SFTConfig.completion_only_loss` where the TRL
  release has it (the VM's 1.12), `DataCollatorForCompletionOnlyLM` keyed on
  the Llama 3 assistant header otherwise (the cluster's 0.13)
- Padding with `<|finetune_right_pad_id|>`, never with the end-of-turn token.
  TRL 0.13 takes every padding token out of the loss, so until 2026-12-27
  adapters trained on the cluster never learned to end an answer. Before
  training, every record is put through the trainer's own collator, and the run
  is refused unless each answer's `<|eot_id|>` is a training target
  (`padToken` and `answersEndingInLoss` in the runtime report)
- Prompt format `ollama-llama3.2-chat`, from `training/llama3_prompt.py`: the
  same system block, headers and end-of-turn token Ollama renders on the VM and
  the GPU service renders on Tillicum, with exactly one BOS added by the
  tokenizer. Since 2026-11-03 (audit finding B14); before that the trainer used
  the tokenizer's `apply_chat_template`, which adds a `Today Date` line the
  model never sees in production. The trainer refuses a tokenizer that does
  not map the four Llama 3 special tokens to one id each.
- No silent truncation: every record is tokenised before training and anything
  longer than `--max-seq-length` fails the run with the offending line numbers
  (`--on-oversized fail`, the default) or is dropped and listed
  (`--on-oversized drop`). Either way `length-report.json` in the output
  directory records every record's prompt and completion token counts, and the
  runtime report carries the summary (`lengthAudit`) and the format
  (`promptFormat`). The admin Training page shows the backend's approximate
  version of the same check (`lengthCheck` in the split manifest) when the
  split is prepared, so an oversized example is usually shortened or rejected
  in review before a run is queued. The two checks can disagree at the margin:
  the backend estimates from characters, the trainer counts real tokens of the
  rendered prompt. A smoke run audits only its 4 + 2 subset, so a green smoke
  run does not prove the full split fits. The queue scripts pass no
  `--on-oversized`, so a queued run fails rather than drops; fix the data in
  review and re-prepare.

The LoRA and optimizer settings are those every version so far was trained
with. Two things changed for v4, both forced by the mixed dataset below: the
window went from 512 to 2048 because a grounded example's user turn is the
production grounded prompt (about 1,000–1,300 tokens), and the loss is masked
to the answer because training on a thousand tokens of syllabus text would
teach the model to reproduce syllabus text. Do not change the rest casually;
automation intentionally leaves hyperparameters alone.

## Dataset format (mixed, v4)

`train.jsonl` and `validation.jsonl` hold one JSON object per line. Every
record has `instruction` (the user turn) and `response` (the assistant turn);
the trainer reads nothing else to build the text. Mixed-format exports also
carry `format` (`bare` or `grounded`), `kind` (`answerable`, `abstain`,
`false_premise`), `question`, and for grounded records `context` (the
retrieved excerpts) and `supportChunkIds`.

| Record | User turn | Teaches |
| --- | --- | --- |
| bare / answerable | the seed's question | standalone Fine-Tuned: answer a bare question |
| grounded / answerable | the production grounded prompt over the retrieved excerpts | Fine-Tuned + RAG: answer from the excerpts |
| grounded / abstain | the same prompt, for a question the excerpts do not answer | say the syllabus does not say |
| grounded / false_premise | the same prompt, for a question that assumes something the excerpts contradict | correct the premise |

The backend renders the grounded prompts at split time with the same
`build_grounded_prompt` production uses, over whatever the production
retriever returns for the seed's question. A grounded record is written only
if every figure in its response (a number, date, time, percentage, range)
appears in those excerpts and, for an answer or a correction, some excerpt
shares enough of its wording to have been its source; this applies to
abstentions and corrections as much as to answers, because a fact the prompt
does not hold cannot be taught from that prompt. An abstention's first
sentence (what the syllabus does not say) is exempt; any sentence after it
(what the syllabus does say) is checked as a citation. `manifest.json` records the template's fingerprint, the
composition per kind against the intended 40/35/15/10 mix, the seeds that
were not rendered grounded with the figures they were missing, and the index
the excerpts came from. Behaviour seeds are authored in
`training/behaviour_seeds/<courseId>.jsonl` and imported with
`backend/scripts/import_behaviour_seeds.py`; after preparing the split, read
`groundedSkipped` in the manifest and rephrase any behaviour seed listed
there so it cites only what retrieval surfaces for its question.

---

## Status / logs

```bash
./training/status_qlora_training.sh
squeue -u $USER
ls -lt training/logs/
sacct -j JOB_ID --format=JobID,State,Elapsed,AllocTRES,Start,End
```

Runtime / metrics files live under the job `TRAINING_OUTPUT_DIR`
(`runtime-report.json`, `evaluation_metrics.json`, etc.).

---

## Local helper tests (no GPU)

```bash
python3 -m unittest \
  training.test_qlora_training_helpers \
  training.test_train_qlora_helpers \
  training.test_compare_inference_helpers \
  -v
```

---

## Recovery and debugging tools

Neither is part of the normal path. Both are kept because they are the way back
when something in the automatic path has gone wrong.

**`scripts/register_course_model.py`** — registers a model version by hand.
A successful run registers its own version through the completion callback; this
exists for an artifact that was produced but never reported, or one an operator
wants recorded deliberately. **Recovery only.**

**`scripts/sync_training_data_to_tillicum.sh`** — copies one course's prepared
export to the cluster over `rsync`. The worker downloads its own dataset from the
backend, so this is not needed normally. **Debugging and recovery only**, for
when the download path itself is what you are investigating.
