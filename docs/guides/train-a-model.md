# Train a model

How a course gets its own model, so the two Fine-Tuned answers work.

There are four parts: start it on the site, run one command on Tillicum, copy
the result to the class server, and give it to the class. **The course's Model
page walks you through it and fills in the commands**, so keep it open. This
guide says what each step does and covers the one step the page leaves to you,
copying the files.

You need an administrator account on the site, a Tillicum account in the
`simswe` group, and a sign-in on the class server. The first time on Tillicum,
do [Set up Tillicum once](#set-up-tillicum-once) first.

## 1. Approve the questions

The model learns from the course's approved questions and their answers. It needs
at least 30. More important than the number: check that each answer is right,
because the model repeats what it is shown. Review them on the course's
**Questions** page.

Professors can do this part, then press **Ask for training** on the Model page.
The request shows up on an administrator's To do page.

## 2. Start it

On the course's **Model** page press **Train this course**, then **Start
training**. The site packs up the approved questions and waits for Tillicum to
come and get them. Questions approved after this moment are not in this version.

Then sign in to Tillicum, with your UW password and Duo:

```bash
ssh <your UW NetID>@tillicum.hyak.uw.edu
```
```bash
cd /gpfs/projects/simswe/$USER/css360-syllabus-bot && git pull --ff-only origin main
```

Now run the command the Model page shows. It looks like this:

```bash
./training/run_training_queue.sh --once --course <course id>
```

It fetches the questions, checks them and starts the job. You can sign out. The
Model page moves on by itself when training ends; allow up to an hour, plus any
wait for a free machine. To see whether it is waiting or running, use
`squeue -u $USER` on Tillicum.

## 3. Copy the result to the class server

When the page reaches **Put it on the class server**, it names two folders: the
trained one on Tillicum, starting with `qlora-runs/`, and where it goes. Sign in
to the class server and copy it, which asks for your UW password and Duo again:

```bash
ssh <your UW NetID>@aiswe.uwb.edu
```
```bash
mkdir -p ~/model_artifacts/<course id>/<version> && scp -r <your UW NetID>@tillicum.hyak.uw.edu:/gpfs/projects/simswe/<your UW NetID>/training_outputs/<folder from the page> ~/model_artifacts/<course id>/<version>/
```

(This copy command was written from the folder names and has not been run yet. If
it needs a change, please fix it here.)

`<version>` is `v1`, `v2` and so on, as the page shows it. The folder from the
page ends in `/adapter`; keep that ending. Check that it arrived:

```bash
ls ~/model_artifacts/<course id>/<version>/adapter
```

You should see `adapter_config.json` and `adapter_model.safetensors`.

## 4. Install it

Still on the class server, in `~/css360-syllabus-bot`, run the three commands
from the Model page, one at a time. In order, they:

1. turn the trained files into a model Ollama can run, and try it once;
2. tell the Fine-Tuned service which course and version that model is for;
3. restart the Fine-Tuned service so it notices.

Then check:

```bash
./scripts/aiswe_finetuned.sh check
```

No line should say FAIL, and the new version should be in the list. The class is
still using the old model.

## 5. Check the answers, then give it to the class

The Model page now asks the new version and the one in class the same few
questions, and shows the answers side by side. The class sees none of it. It
takes a few minutes, because students' questions always go first, and it cannot run while GPU mode is
on. **Change the questions** edits the list, which is kept for the course's next versions too.
Pick questions that are not among the approved ones: the model has seen those.

When you like the answers, press **Give to class** and confirm. The button works
even if the check did not finish. The site first asks the
server whether it can really run that version, and refuses if it can't, so
nothing breaks if you missed a step.

Then ask a few questions on the course's **Ask** page and read the answers.
Cached Fine-Tuned answers from the old model are no longer used, so press
**Cache** on the course's Class page before its next class.

## Go back to an earlier model

Press **Give to class** on the earlier version on the Model page. It works as
long as that version is still installed, so don't remove old ones during a term.

## If training fails

The Model page says why in plain words. Then press the button it offers to train
again.

| What happened | What to do |
| --- | --- |
| The training computer was not ready | Train again. If one machine keeps failing, avoid it with `--exclude-node <name>` on the Tillicum command. |
| A question or answer is too long | Shorten or reject the one it names on the Questions page, then train again |
| Tillicum says "No queued training runs." though the page is waiting | Check the course id in the command |
| Training finished but the page did not notice | Run the same Tillicum command again. It delivers any news that got lost, and never starts the same run twice. |
| The page has said "Training" for more than six hours | Look at `squeue -u $USER`. If the job is gone, train again from the page. |

More detail on each of these is in
[Tillicum operations](../tillicum-operations.md).

## Set up Tillicum once

For each person who trains models:

1. **Get the code** into `/gpfs/projects/simswe/$USER/css360-syllabus-bot`
   with `git clone`.
2. **Make a Python environment** at `/gpfs/projects/simswe/$USER/venvs/qlora`
   and install `training/requirements.txt` in it.
3. **Get access to the base model.** Accept the license for
   `meta-llama/Llama-3.2-3B-Instruct` on Hugging Face, then save a Hugging Face
   token in `/gpfs/projects/simswe/$USER/huggingface/token`.
4. **Connect it to the site.** Copy `.env.example` to `.env.local` and set
   `TRAINING_API_BASE_URL=https://aiswe.uwb.edu` and `TRAINING_WORKER_TOKEN`,
   using the same token as `backend/.env` on the class server. Then make the
   file private, because other people share that disk:

   ```bash
   chmod 600 .env.local
   ```

5. **Try it.** This only looks, and starts nothing:

   ```bash
   ./training/run_training_queue.sh --once --dry-run
   ```

## Clean up old training files

Training leaves large files on Tillicum that nobody needs afterwards. This shows
what could go and deletes nothing:

```bash
./training/cleanup_training_outputs.sh
```

Add `--apply` to delete them. It never offers a finished model.

## More

- [training/README.md](../../training/README.md): the training settings, the
  data format, and training on the class server's own processor (an experiment)
- [Tillicum operations](../tillicum-operations.md): what happens when the
  connection drops, job times, secrets
