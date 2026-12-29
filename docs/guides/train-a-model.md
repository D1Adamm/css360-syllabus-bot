# Train a model

How a course gets its own model, so the two Fine-Tuned answers work.

You start it on the site and paste one line into Terminal. The model is trained
on Tillicum, sent to the class server and installed there by itself. Then you
compare its answers with the current model's and decide whether the class gets
it. **The course's Model page walks you through it**, so keep it open.

You need an administrator account on the site and a Tillicum account in the
`simswe` group. The first time on Tillicum, do
[Set up Tillicum once](#set-up-tillicum-once) first.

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

Then copy the line the Model page shows, paste it into Terminal on your own
computer and press Enter. It asks for your UW password and Duo, once. It looks
like this:

```bash
ssh -t <your UW NetID>@tillicum.hyak.uw.edu 'cd /gpfs/projects/simswe/$USER/css360-syllabus-bot && git pull --ff-only https://github.com/D1Adamm/css360-syllabus-bot.git main && ./training/run_training_queue.sh --once --course <course id>'
```

The page fills in your NetID when you sign in to the site with your UW address.
Otherwise replace `YOUR-NETID` yourself.

It gets the newest code, fetches the questions, checks them and starts the job.
When it is done you can close Terminal.

## 3. Wait

The rest happens by itself, and the Model page shows how far it is:

1. **Training.** A few minutes for a course of about 100 questions, plus any wait
   for a free machine.
2. **Put it on the class server.** The training job sends the model to the site.
   The class server checks that nothing was damaged, waits for a quiet moment if
   students are asking questions, and installs it. This takes a few minutes.
3. **Check the answers** starts.

The class keeps its current model the whole time. If a step fails, the page says
what happened and what to press.

## 4. Check the answers, then give it to the class

The Model page now asks the new version and the one in class the same few
questions, and shows the answers side by side. The class sees none of it. It
takes a few minutes, because students' questions always go first, and it cannot run while GPU mode is
on. **Change the questions** edits the list, which is kept for the course's next versions too.
Pick questions that are not among the approved ones: the model has seen those.

When you like the answers, press **Give to class** and confirm. The button works
even if the check did not finish. The site first asks the server whether it can
really run that version, and refuses if it can't, so nothing breaks if you
missed a step.

If the current model is better, press **Keep version 3** (or whichever is in
class). The class keeps it, and the new version moves to **Other versions**,
where you can still give it to the class later.

Then ask a few questions on the course's **Ask** page and read the answers.
Cached Fine-Tuned answers from the old model are no longer used, so press
**Cache** on the course's Class page before its next class.

## Go back to an earlier model

On the Model page, open **Other versions** and press **Give to class** on the
earlier one. It works as
long as that version is still installed, so don't remove old ones during a term.

## If training fails

The Model page says why in plain words. Then press the button it offers to train
again.

| What happened | What to do |
| --- | --- |
| The training computer was not ready | Train again. If one machine keeps failing, avoid it with `--exclude-node <name>` at the end of the line, before the last `'`. |
| A question or answer is too long | Shorten or reject the one it names on the Questions page, then train again |
| Tillicum says "No queued training runs." though the page is waiting | Check the course id in the command |
| Training finished but the page did not notice, or the model did not arrive | Paste the same line again. It delivers what got lost, the model too, and never trains the same run twice. |
| The model arrived but installing it did not work | Press **Try again** on the page. If that fails too, [install it by hand](#install-it-by-hand). |
| The page has said "Training" for more than six hours | Look at `squeue -u $USER`. If the job is gone, train again from the page. |

More detail on each of these is in
[Tillicum operations](../tillicum-operations.md).

## Install it by hand

You only need this when the automatic way does not work, for a model that was
trained before the site could do this, or for one trained on the class server itself.
The page has the folder names and commands under **Install it by hand**, once
something went wrong.

1. Sign in to the class server and copy the trained folder there. This asks for
   your UW password and Duo:

   ```bash
   mkdir -p ~/model_artifacts/<course id>/<version> && scp -r <your UW NetID>@tillicum.hyak.uw.edu:/gpfs/projects/simswe/<your UW NetID>/training_outputs/<folder from the page> ~/model_artifacts/<course id>/<version>/
   ```

   `<version>` is `v1`, `v2` and so on. The folder from the page ends in
   `/adapter`; keep that ending. It holds `adapter_config.json` and
   `adapter_model.safetensors`.

2. In `~/css360-syllabus-bot`, run the two commands from the page. The first
   turns the files into a model Ollama can run. The second tells the Fine-Tuned
   service about it, which notices by itself.

3. Check. No line should say FAIL, and the new version should be in the list:

   ```bash
   ./scripts/aiswe_finetuned.sh check
   ```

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
