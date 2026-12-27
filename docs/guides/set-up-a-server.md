# Set up a server

How to put Syllabus Model Lab on a new Linux server.

> **Nobody has done this from start to finish yet.** The steps come from how
> aiswe.uwb.edu is set up today and from the install scripts, but they have not
> been run in one go on an empty machine. If a step is wrong, please fix it here.

To try the site on your own computer, use the
[README](../../README.md#run-it-on-your-computer) instead.

## What you need

- A Linux server with systemd and Nginx, a web address with an HTTPS
  certificate, and an account that can use `sudo`. Today's server has 8
  processor cores and 15 GB of memory. The processor is what limits how many
  students can ask at once.
- PostgreSQL 14 or newer, Python 3.11 or newer, Node 22.12 or newer, and
  [Ollama](https://ollama.com) installed as a system service.
- Only for training models: UW Tillicum access.

What will be running when you finish:

| Program | Listens on | Started by |
| --- | --- | --- |
| Nginx | 443, the only one open to the internet | system |
| Backend (`aiswe-backend`) | 127.0.0.1:8001 | your account |
| Fine-Tuned service (`aiswe-finetuned`) | 127.0.0.1:9001 | your account |
| Ollama for Base, RAG and search (`ollama`) | 127.0.0.1:11434 | system |
| Ollama for course models (`ollama-finetuned`) | 127.0.0.1:11435 | system |
| PostgreSQL | local only | system |

There are two Ollamas because one can't keep the shared model and a course's
model loaded at the same time. With a single one it swaps them on nearly every
question, which is what broke a class in October 2026
([why](../classroom-capacity.md#what-actually-happened)).

## 1. Get the code

```bash
git clone https://github.com/D1Adamm/css360-syllabus-bot.git ~/css360-syllabus-bot && cd ~/css360-syllabus-bot
```
```bash
python3 -m venv backend/.venv && backend/.venv/bin/pip install -r backend/requirements.txt
```

## 2. Make the database

Create a PostgreSQL database and a user for it, then build the tables. It asks
for the password; don't put the password in the command, where other people on
the server could see it:

```bash
psql -h localhost -U <user> -d <database> -v ON_ERROR_STOP=1 -f backend/db/schema.sql
```

A new database needs only this file. The ones in `backend/db/migrations/` are for
updating a database that already has data.

## 3. Fill in the settings

```bash
cp docs/templates/backend.env.production.example backend/.env && chmod 600 backend/.env
```

Then edit `backend/.env`. These are the ones to look at:

| Setting | What to put |
| --- | --- |
| `DATABASE_URL` | The address from step 2 |
| `CORS_ALLOWED_ORIGINS`, `APP_PUBLIC_ORIGIN` | The site's address, such as `https://aiswe.uwb.edu` |
| `TRAINING_WORKER_TOKEN` | A long random password that Tillicum will use: `openssl rand -hex 32`. Without it, training is off. |
| `AUTO_STARTER_SEED_GENERATION` | Keep `false`. If the line is missing it counts as on, and uploading a syllabus then ties up the models for minutes. |
| `ANSWER_CACHE_ENABLED` | `true` lets answers be cached before class |
| `CLASSROOM_AUTO_PREPARE` | `false` means staff choose what to cache. `true` caches approved questions every night. |

Everything else has a default that works; `backend/.env.example` explains each
one.

For the website, make a file called `.env.local` in the project folder with one
line:

```
VITE_API_BASE_URL=https://<your site>/api
```

The `/api` at the end has to be there.

## 4. Set up the models

```bash
ollama pull llama3.2:3b && ollama pull nomic-embed-text
```

Then the second Ollama. Compare `systemctl cat ollama` with
`training/inference_service/ollama-finetuned.service` first: the program path,
user, group and models folder have to match. Then:

```bash
sudo cp training/inference_service/ollama-finetuned.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now ollama-finetuned
```

This should list the same models as the first one:

```bash
curl -s http://127.0.0.1:11435/api/tags
```

## 5. Start the backend and the Fine-Tuned service

These run under your own account. The first line lets them keep running after you
sign out, and start by themselves when the server restarts:

```bash
loginctl enable-linger $USER
```
```bash
mkdir -p ~/.config/systemd/user && sed "s|@REPO_ROOT@|$PWD|g" docs/templates/aiswe-backend.service > ~/.config/systemd/user/aiswe-backend.service && systemctl --user daemon-reload && systemctl --user enable --now aiswe-backend
```
```bash
curl -s http://127.0.0.1:8001/api/health
```

Run only one copy of the backend. The line of waiting questions lives inside it,
so a second copy would break the limit.

```bash
./scripts/aiswe_finetuned.sh install
```

That sets the service up. It has nothing to serve until the first course model is
installed ([Train a model, step 4](train-a-model.md#4-install-it)). For that
step the server also needs:

- the base model's files, `meta-llama/Llama-3.2-3B-Instruct`, downloaded with a
  Hugging Face account that accepted its license;
- a copy of [llama.cpp](https://github.com/ggml-org/llama.cpp) in
  `~/model_artifacts/llama.cpp`, with its own `.venv` holding `gguf`, `torch`,
  `transformers` and `safetensors`. The installer uses it to convert models.

## 6. Put Nginx in front

Build the website and copy it to where Nginx looks:

```bash
npm ci && npm run build && sudo cp -a dist/. /usr/share/nginx/html/ && sudo restorecon -R /usr/share/nginx/html
```

(`restorecon` is for servers with SELinux, such as Red Hat; leave it out
elsewhere.)

Use [nginx-aiswe.conf](../templates/nginx-aiswe.conf) as the pattern for the
site's settings. Four lines in it matter more than they look:

| Line | Without it |
| --- | --- |
| `try_files $uri $uri/ /index.html` | Links such as `/join` open a "not found" page |
| `X-Forwarded-For $proxy_add_x_forwarded_for` | The backend thinks the whole class is one person, so a few mistyped codes can lock everyone out for ten minutes |
| `proxy_read_timeout 300` | A student waiting in line gets an error after one minute |
| `client_max_body_size 11m` | Syllabus files over 1 MB are refused |

Check it before you turn it on:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

## 7. Make the first administrator

```bash
backend/.venv/bin/python backend/scripts/bootstrap_admin_invite.py --origin https://<your site>
```

Open the link within an hour and choose your email and password. Everyone else is
invited from the **People** page. To do should show no service that is down, apart
from the Fine-Tuned one until a model is installed.

## 8. Only if you use Tillicum

- **Training:** give each person who trains the token from step 3, and follow
  [Set up Tillicum once](train-a-model.md#set-up-tillicum-once).
- **Graphics card for class:** install the watchdog that switches back to this
  server when the card stops:

  ```bash
  ./scripts/gpu_failback_watchdog.sh install
  ```

## 9. Back it up

Nothing backs this up by itself. These can't be made again, so copy them
somewhere off the server on a schedule:

- the database (`pg_dump`, as in
  [Update the site, step 2](update-the-site.md#2-save-a-way-back));
- `backend/course_data/`, the uploaded syllabi;
- `backend/.env` and `~/.config/aiswe/`, the settings. They contain secrets, so
  keep the copy private;
- `~/model_artifacts/`, the trained models.
