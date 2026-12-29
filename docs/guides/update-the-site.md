# Update the site

How new code gets from GitHub onto aiswe.uwb.edu, and how to take it back off.

Nothing deploys by itself. Someone signs in to the class server and does this by
hand, in about ten minutes. Pick a time when no class is running: anyone waiting
for an answer during step 6 has to ask again.

The site only ever runs `main`. Merge your branch and push `main` first, with
the [tests](../../README.md#tests) passing.

All commands run on the class server, in the project folder:

```bash
ssh <your UW NetID>@aiswe.uwb.edu
```
```bash
cd ~/css360-syllabus-bot
```

Then paste this once. It lets the database commands below read the password from
`backend/.env`. Never write `"$DATABASE_URL"` or the password into a command:
other people signed in to the server can see the text of a running command.

```bash
withdb() ( set -a; source backend/.env; set +a; r=${DATABASE_URL#*://}; l=${r%%@*}; p=${l#*:}; export PGPASSWORD="$(printf '%b' "${p//\%/\\x}")"; "$@" -d "${DATABASE_URL%%://*}://${l%%:*}@${r#*@}" )
```

If a later command says `withdb: command not found`, you have signed in again
since. Paste it again.

## 1. Look before you touch

```bash
git log --oneline -1 && git status -sb && systemctl --user is-active aiswe-backend aiswe-finetuned
```

You should see the version that is live now, no changed files (files marked
`??` are fine), and `active` twice.

## 2. Save a way back

This copies the website, the database, the settings and the current version
into a private folder, and remembers where that folder is.

```bash
B=~/backups/deploy-$(date +%Y%m%d-%H%M%S) && mkdir -p "$B" && chmod 700 "$B" && echo "$B" > ~/backups/latest-deploy && git rev-parse HEAD > "$B/previous-commit.txt" && cp -p backend/.env "$B/backend.env" && cp -a /usr/share/nginx/html "$B/html" && withdb pg_dump -Fc -f "$B/database.dump" && pg_restore -l "$B/database.dump" | grep -c 'TABLE DATA'
```

It ends with a number, the count of tables saved, which should be 19 or more.
If you see an error instead, stop here.

## 3. See what is coming

```bash
git fetch origin && git log --oneline HEAD..origin/main && git diff --name-only HEAD origin/main | grep -E 'backend/db/migrations/|backend/requirements.txt|training/inference_service/|^training/|backend/app/(course_rag|rag|retrieval_diversity|retrieval_facets|grounded_rag).py'
```

The first lines are the changes. Any file names after them mean one extra job:

| File in the list | Extra job |
| --- | --- |
| `backend/db/migrations/…` | Update the database, in step 5 |
| `backend/requirements.txt` | Install Python packages, in step 5 |
| `training/inference_service/…` | Restart the Fine-Tuned service, in step 6 |
| `training/…` | Update Tillicum too, at the end |
| `backend/app/course_rag.py`, `rag.py`, `retrieval_…` or `grounded_rag.py` | Cached RAG and Fine-Tuned + RAG answers stop being used. Cache them again on each course's Class page before its next class. |

No file names means none of these apply.

## 4. Get the code and test it

```bash
git pull --ff-only origin main
```
```bash
backend/.venv/bin/python -m pytest backend/tests -q
```
```bash
backend/.venv/bin/python -m pytest training scripts -q
```

The live site is still running the old code, so this is a safe place to stop.
The tests cannot touch the real database.

## 5. Extra jobs, only if step 3 listed them

**Database.** Run this once for each new migration file, in number order:

```bash
withdb psql -v ON_ERROR_STOP=1 -f backend/db/migrations/<file name>.sql
```

Migrations only add things, and running one twice does no harm. The old code
keeps working after one.

**Python packages:**

```bash
backend/.venv/bin/pip install -r backend/requirements.txt
```

## 6. Put it live

Build the website, then swap it in and restart the backend:

```bash
npm ci && npm run build
```
```bash
sudo cp -a dist/. /usr/share/nginx/html/ && sudo restorecon -R /usr/share/nginx/html && systemctl --user restart aiswe-backend && sleep 3 && curl -s http://127.0.0.1:8001/api/health
```

You should see `{"status":"ok","service":"syllabus-model-lab-backend"}`.
(`restorecon` gives the copied files the security label the web server needs to
read them.)

If step 3 listed `training/inference_service/` (`install` updates the service's
own settings file and changes nothing else):

```bash
./scripts/aiswe_finetuned.sh install && ./scripts/aiswe_finetuned.sh restart
```

## 7. Check it with your own eyes

1. Sign in at [aiswe.uwb.edu](https://aiswe.uwb.edu) as an administrator. **To
   do** should say "Everything is running."
2. Open a course that is in class, go to **Ask**, and ask something. All four
   answers should arrive.
3. Look at whatever you changed.

For a deeper check of the Fine-Tuned answers, see
[Check everything at once](fix-a-problem.md#check-everything-at-once).

## Update Tillicum

Only when `training/` changed. Sign in there (UW password and Duo) and pull:

```bash
cd /gpfs/projects/simswe/$USER/css360-syllabus-bot && git pull --ff-only origin main && ./training/run_training_queue.sh --once --dry-run
```

The last part only looks: it shows that Tillicum can still reach the site, and
starts nothing.

## Go back to the old version

This puts back the code and the website from step 2.

```bash
B=$(cat ~/backups/latest-deploy) && git switch --detach "$(cat "$B/previous-commit.txt")" && sudo cp -a "$B/html/." /usr/share/nginx/html/ && sudo restorecon -R /usr/share/nginx/html && systemctl --user restart aiswe-backend && sleep 3 && curl -s http://127.0.0.1:8001/api/health
```

If the update restarted the Fine-Tuned service, restart it again now.

Then fix the problem on a new branch and merge it. To put the server back on
`main` when the fix is ready, run `git switch main` and start again from step 1.

**Do not restore the database to undo an update.** The old code works with the
newer database, and restoring would erase every rating, question and account
saved since the backup. The database copy is only for when the data itself is
damaged.

**Going back leaves `backend/.env` alone, and that is right.** If you ever need
an old setting, copy that one line out of the saved `backend.env`, not the whole
file. The database password was changed on 2026-12-27, so the `DATABASE_URL` line
in any copy saved before then no longer works.

A course's model does not change when you go back. To return to an earlier
model, see [Go back to an earlier model](train-a-model.md#go-back-to-an-earlier-model).

## Things not to do on the server

- `git clean`, `git stash -u` or `git checkout .`: they delete files that exist
  only there.
- Editing code in place. Change it on your computer and deploy it.
- Restarting `ollama` or `ollama-finetuned`. A code update never needs it.
