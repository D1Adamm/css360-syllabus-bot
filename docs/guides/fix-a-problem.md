# Fix a problem

Start at the top and stop when it works.

1. Sign in as an administrator and open **To do**. If a service is down, it says
   so and shows the command to type.
2. If To do says "Everything is running", find what you see in the tables below.
3. If the site doesn't open at all, go to
   [The site is down](#the-site-is-down).

Commands run on the class server, in the project folder, unless a line says
otherwise:

```bash
ssh <your UW NetID>@aiswe.uwb.edu
```
```bash
cd ~/css360-syllabus-bot
```

## The site is down

Ask the backend whether it is alive:

```bash
curl -s http://127.0.0.1:8001/api/health
```

**No answer.** Restart it, then read what it says if it still doesn't start:

```bash
systemctl --user restart aiswe-backend && sleep 3 && curl -s http://127.0.0.1:8001/api/health
```
```bash
journalctl --user-unit aiswe-backend --since '-10 min' --no-pager | tail -40
```

**It answers, but the site doesn't open.** Then the trouble is Nginx, which sits
in front:

```bash
systemctl status nginx --no-pager; sudo nginx -t; sudo tail -n 30 /var/log/nginx/error.log
```

**It broke right after an update.**
[Go back to the old version](update-the-site.md#go-back-to-the-old-version)
first, and find out why afterwards.

## Answers are missing or slow

| What you see | What it means | What to do |
| --- | --- | --- |
| Both Fine-Tuned answers fail, Base and RAG work | The Fine-Tuned service stopped | `./scripts/aiswe_finetuned.sh check`, then `./scripts/aiswe_finetuned.sh start` |
| "No published course model yet" | This course has no model given to the class | [Train one](train-a-model.md), or press **Give to class** on the Model page if one is ready |
| "That model version is not available" | The class's version is not installed on this server | [Install it](train-a-model.md#install-it-by-hand), or give the class a version that is |
| Base and RAG fail | The main Ollama stopped, or a model is missing | `systemctl status ollama`, then `sudo systemctl restart ollama`. To do names a missing model. |
| Both RAG answers say there is no syllabus to search | The syllabus was never prepared | Open the course's **Settings** and use **Replace syllabus** |
| "Busy right now", or a long wait in line | Too many people asking at once | Keep the page open, or wait a minute and ask again. Before next time, [cache the answers](get-ready-for-class.md#the-day-before). |
| The first answer takes half a minute, the rest are fine | The models were not in memory yet | Normal. [Load them before class](get-ready-for-class.md#half-an-hour-before). |
| Every answer is slow | Something else is using the server | `uptime` and `free -h`. On the Class page, stop any caching that is running. |

## People can't get in

| What you see | What to do |
| --- | --- |
| A student's class code doesn't work | Check the code on the Class page. If it was turned off or has run out, make a new one. |
| The whole class is told to wait after wrong codes | It clears after ten minutes. If it hits everyone at once, Nginx is not passing on each student's address; see [Nginx](set-up-a-server.md#6-put-nginx-in-front). |
| A student lost their earlier courses | They cleared cookies or changed device. They type the code again and count as a new student. |
| Someone forgot their password | An administrator opens **People**, picks the person and makes a **New password link**. Links work once. |
| An invitation link doesn't work | It was used already or ran out. Make a new one on **People**. |
| No administrator can sign in | On the server: `backend/.venv/bin/python backend/scripts/bootstrap_admin_invite.py --origin https://aiswe.uwb.edu --force`. It prints a link for a new administrator account, and the Activity page keeps a note of it. |

## A syllabus won't upload

It has to be a PDF or text file under 10 MB. A scanned PDF is a picture with no
words in it, so nothing can be read from it: export the syllabus from the
original document instead. If a file under 10 MB is refused, check the size limit
in [Nginx](set-up-a-server.md#6-put-nginx-in-front).

## Training problems

See [If training fails](train-a-model.md#if-training-fails).

## Graphics card problems

Only when a Tillicum graphics card is being used for a class. Start with:

```bash
./scripts/classroom_gpu_mode.sh status
```

| What you see | What to do |
| --- | --- |
| Students get errors and `status` says the GPU service is unreachable | Wait a minute. A watchdog switches the site back to the class server by itself. To do it now, run the [stop command](get-ready-for-class.md#for-a-big-class-use-a-graphics-card-for-the-day). |
| The stop command itself fails | `rm ~/.config/aiswe/generation-mode.json`. Without that file the site uses the class server. |
| `MODE: VM (normal)` when you expected the graphics card | `status` says when and why it switched back. The usual reason is that the reserved time ran out. |
| The watchdog is `NOT RUNNING` or `NOT INSTALLED` | `./scripts/gpu_failback_watchdog.sh install` |

More symptoms are in
[Classroom GPU mode, section 13](../classroom-gpu-mode.md#13-troubleshooting).

## After the server restarts

Everything starts by itself. Check with:

```bash
./scripts/aiswe_finetuned.sh check; curl -s http://127.0.0.1:8001/api/health
```

If the site came up but the backend didn't until you signed in, the account's
"linger" setting is off. Turn it on once: `loginctl enable-linger $USER`.

## Check everything at once

This signs in as you, asks a real question of each kind for each course you
name, and prints PASS or FAIL for every step. It asks for your administrator
password and does not keep it.

```bash
backend/.venv/bin/python scripts/verify_finetuned_production.py --admin-email <your email> --course <course id>
```

Add `--course <course id>` again for each course. A course's id is at the bottom
of its Settings page. Name the courses, because without that it checks two old
ones.

## The last way out: Fine-Tuned answers from Tillicum

If the Fine-Tuned service on the class server can't be repaired today, Tillicum
can write the two Fine-Tuned answers for a while. It needs a Tillicum account and
Duo. The steps are in
[Tillicum operations](../tillicum-operations.md#inference-the-tillicum-fallback).
Base and RAG don't need it.

## Where the logs are

| Program | Command |
| --- | --- |
| Backend | `journalctl --user-unit aiswe-backend --since '-30 min' --no-pager` |
| Fine-Tuned service | `./scripts/aiswe_finetuned.sh logs` |
| Ollama | `journalctl -u ollama --since '-30 min' --no-pager` (and `-u ollama-finetuned`) |
| Nginx | `sudo tail -n 100 /var/log/nginx/error.log` |
| Training | `training/logs/` on Tillicum |

`journalctl --user` finds nothing on this server; use `--user-unit` as above.
No question or answer text is written to the backend log. Nobody is alerted when
something stops, so somebody has to look.
