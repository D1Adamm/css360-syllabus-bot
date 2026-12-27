# Putting cached answers into production, 2026-12-25

> **Don't copy the database commands from this record.** `"$DATABASE_URL"` in a
> command shows the database password to anyone signed in to the server. Use
> `withdb` from [Update the site](../guides/update-the-site.md) instead.

A record of one deployment, kept as it was written. For today's steps, see
[Update the site](../guides/update-the-site.md).

These steps were run on 2026-12-25, from `53b0c8a` to `1ea4c60`, and are kept
as the record and for the way back. Step 8 was done with
`CLASSROOM_AUTO_PREPARE=false`. It follows the standing procedure in
[Update the site](../guides/update-the-site.md) and adds only what this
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

## 1. Merge (on the development machine, on approval)

`feat/compare-answer-cache` is merged into `main` with `--no-ff` and pushed.
Nothing on the VM changes.

## 2. Before pulling (VM, read-only apart from the backup directory)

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
backup in [Update the site](../guides/update-the-site.md#2-save-a-way-back) also covers service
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

## 3. Pull (tracked files only; untracked and ignored files are not touched)

```bash
cd ~/css360-syllabus-bot && git pull --ff-only origin main && git rev-parse --short HEAD && git status --short
```

## 4. Tests under the VM's own Python (safe: no database, no `.env`)

```bash
cd ~/css360-syllabus-bot && backend/.venv/bin/python -m pytest backend/tests -q 2>&1 | tail -2 && backend/.venv/bin/python -m pytest training scripts -q 2>&1 | tail -2
```

## 5. Migration 004 (changes the production database: three new tables only)

It creates `classroom_questions`, `answer_cache` and `classroom_preparation`.
No existing table, column or row changes, and the old code ignores the new
tables, so it is safe to apply before the restart. Running it twice is a
no-op.

```bash
cd ~/css360-syllabus-bot && (set -a && source backend/.env && set +a && psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/db/migrations/004_classroom_answer_cache.sql && psql "$DATABASE_URL" -Atc "select count(*) from information_schema.tables where table_name in ('classroom_questions', 'answer_cache', 'classroom_preparation')")
```

Expect `3`.

## 6. Frontend (publishes the new build; Nginx is reloaded, not restarted)

```bash
cd ~/css360-syllabus-bot && npm ci && npm run build
```
```bash
cd ~/css360-syllabus-bot && sudo cp -a dist/. /usr/share/nginx/html/ && sudo restorecon -R /usr/share/nginx/html && sudo nginx -t && sudo systemctl reload nginx
```

## 7. Backend restart (the one moment of interruption; an in-flight generation fails once)

```bash
systemctl --user restart aiswe-backend && sleep 3 && curl -s http://127.0.0.1:8001/api/health && echo && systemctl --user show aiswe-backend -p ActiveState -p NRestarts && journalctl --user-unit aiswe-backend --since '-2 min' --no-pager -o cat | grep -iE 'traceback|error|Application startup complete' | tail -5
```

Then the standing checks in
[Update the site](../guides/update-the-site.md#7-check-it-with-your-own-eyes), and with the feature still
off:

- a course's **Class** page opens, says classroom
  answers are switched off, and lists the course's questions;
- a question on the course's **Ask** page answers all four approaches as before.

At this point the deployment is complete and behaves as before, apart from the
new page and three extra fields on the generate responses.

## 8. Turn the feature on (a separate decision; needs a second backend restart)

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

## Turning it off, and rolling back

Off, without undoing anything (stored answers stay and are simply not used):

```bash
cd ~/css360-syllabus-bot && sed -i 's/^ANSWER_CACHE_ENABLED=.*/ANSWER_CACHE_ENABLED=false/' backend/.env && grep -c '^ANSWER_CACHE_ENABLED=false' backend/.env
```

then restart the backend (step 7). To turn it on again, run the same command
with `false` changed to `true`.

That is the first thing to try for any problem that began at step 8. If the
problem began with the deployment itself (steps 6 and 7), put the previous
code and site back, as in [Update the site](../guides/update-the-site.md#go-back-to-the-old-version):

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

