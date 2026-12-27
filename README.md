# Syllabus Model Lab

A class website where students ask one question about their course and get four
AI answers side by side, then rate them. The ratings show which way of building
the AI works best for a real syllabus.

It runs at [aiswe.uwb.edu](https://aiswe.uwb.edu) for courses at UW Bothell's
School of STEM. It is a teaching and research project, not an official
University of Washington service.

![A student asks how much the third sprint counts. RAG and Fine-Tuned + RAG say 10%, Base says 20 to 30%, Fine-Tuned says 30%.](docs/images/four-answers.png)

*The live site answering one question about CSS 360D. The syllabus says 10%, so
here the two that read the syllabus are right and the other two are not.*

## The four answers

All four use the same small language model, Llama 3.2 3B. What changes is what
the model gets to know about the course.

| Answer | What it knows |
| --- | --- |
| **Base** | Nothing about the course. This is the starting point to compare against. |
| **RAG** | The site finds the parts of the syllabus that fit the question and hands them to the model with it. |
| **Fine-Tuned** | The model was trained on questions and answers about this course. It does not see the syllabus when it answers. |
| **Fine-Tuned + RAG** | Both: the trained model, with the syllabus parts handed to it. |

## Who uses it

- **Students** type a class code at `/join` and start asking. They have no
  account, and the site never asks for a name, email or NetID. They can also
  suggest questions for the course.
- **Professors** get an invitation link from an administrator. They upload the
  syllabus, review questions, hand out the class code and read the results for
  their own courses.
- **Administrators** see every course. They also invite people, train models
  and look after the server.

## How a course goes from new to in use

1. A professor or administrator creates the course and uploads its syllabus.
   Base and RAG can answer right away.
2. Questions with good answers are added: written on the site, imported from a
   file, or suggested by students. Staff approve or reject each one.
3. With 30 approved questions, an administrator trains the course's own model.
   Once it is given to the class, Fine-Tuned and Fine-Tuned + RAG answer too.
4. The professor puts the class code on the board. Students ask and rate.
5. The Results page shows the ratings and downloads them as a spreadsheet.

## What it is made of

```
 Browser ──► Nginx ──► Backend ──► PostgreSQL        courses, questions, ratings, accounts
            (website)  (FastAPI) ├► Ollama            writes Base and RAG
                                 └► Fine-tuned service ► second Ollama
                                                      writes the two Fine-Tuned answers

 Tillicum ──► Backend       trains a course model when somebody starts it there
```

Everything except Tillicum runs on one server at UW Bothell.

| Name you will meet | What it is |
| --- | --- |
| **Ollama** | The program that runs language models on our own server, so no question goes to an outside AI company. |
| **Fine-tuned service** (`aiswe-finetuned`) | A small program that picks the right trained model for each course. |
| **Tillicum** | UW's computer cluster with graphics cards. Training needs one; answering does not. Signing in takes a UW password and Duo, so a person always starts training by hand. |
| **Class server** or **VM** | The UW Bothell machine behind aiswe.uwb.edu. |
| **Adapter** | The file that training makes. It holds what one course's model learned, and sits on top of the shared model. |

For how a question travels through all this, see
[docs/architecture.md](docs/architecture.md).

## Run it on your computer

You need [Node](https://nodejs.org) 22.12 or newer (22, 24 or 26), Python 3.11
or newer, PostgreSQL 14 or newer, and [Ollama](https://ollama.com). Run
everything from the top folder of the project.

**1. Install the project's parts.**

```bash
npm install
```
```bash
python3 -m venv backend/.venv && backend/.venv/bin/pip install -r backend/requirements.txt
```

**2. Make the database.**

```bash
createdb syllabus_bot && psql syllabus_bot -v ON_ERROR_STOP=1 -f backend/db/schema.sql
```

**3. Make the two settings files.** The second one works as it is.

```bash
cp backend/.env.example backend/.env && cp .env.example .env.local
```

Open `backend/.env` and set `DATABASE_URL`. For a database on your own machine
that is usually `postgresql://localhost:5432/syllabus_bot`.

**4. Get the two models.** Ollama has to be running.

```bash
ollama pull llama3.2:3b && ollama pull nomic-embed-text
```

**5. Start the backend and the website**, each in its own terminal.

```bash
backend/.venv/bin/uvicorn app.main:app --reload --host 127.0.0.1 --port 8001 --app-dir backend
```
```bash
npm run dev
```

**6. Make yourself the first administrator.** This prints a link that works
once, for an hour. Open it and choose your email and password.

```bash
backend/.venv/bin/python backend/scripts/bootstrap_admin_invite.py --origin http://localhost:5173
```

You land on the To do page. To try it as a student, create a course, upload a
syllabus, make a class code on the course's **Class** page, and open
`http://localhost:5173/join` in a private window.

**What to expect.** Base and RAG answer. The two Fine-Tuned answers say the
course has no model, and To do says they are not working. That is normal here:
trained models live on the class server.

**If something is off:**

| You see | Do this |
| --- | --- |
| You are signed out right after signing in, in Safari | Set `AUTH_COOKIE_SECURE=false` in `backend/.env` and restart the backend |
| You are signed out right after signing in, in any browser | Check that `.env.local` says `VITE_API_BASE_URL=/api`, then restart `npm run dev` |
| Every page says it can't reach the server | Open `http://127.0.0.1:8001/api/health`. If nothing answers, look at the backend's terminal; it is usually `DATABASE_URL` |
| Base and RAG fail | Ollama is not running, or step 4 was skipped |

## I want to…

| Job | Guide |
| --- | --- |
| Put new code on the live site, or take it back off | [Update the site](docs/guides/update-the-site.md) |
| Train a course's model and give it to the class | [Train a model](docs/guides/train-a-model.md) |
| Make sure everything is ready before students arrive | [Get ready for class](docs/guides/get-ready-for-class.md) |
| Find out why something stopped working | [Fix a problem](docs/guides/fix-a-problem.md) |
| Set the whole thing up on a new server | [Set up a server](docs/guides/set-up-a-server.md) |
| Understand the code or the data | [Architecture](docs/architecture.md) and [Data model](docs/data-model.md) |
| See what is unfinished | [Remaining work](docs/remaining-work.md) |

Everything else is listed in [docs/README.md](docs/README.md).

## Where things are in the code

| Folder | What is in it |
| --- | --- |
| `src/` | The website (React and TypeScript). Pages are in `src/pages/`, by who uses them. Colors are in `src/styles/colors/`, one file for light and one for dark. |
| `backend/app/` | The backend (Python, FastAPI): sign-in, courses, finding syllabus parts, asking the models |
| `backend/db/` | `schema.sql` builds a new database. `migrations/` updates one that already has data. |
| `scripts/` | Commands run on the class server |
| `training/` | Commands run on Tillicum, and the fine-tuned service in `training/inference_service/` |
| `evaluation/` | The research benchmarks and their saved results |
| `docs/` | Guides and reference |

## Tests

Run these before you merge. They need no database, no Ollama and no internet.

```bash
npm test && npm run lint && npm run build
```
```bash
backend/.venv/bin/python -m pytest backend/tests -q
```
```bash
backend/.venv/bin/python -m pytest training scripts -q
```

Keep the two Python commands separate. The backend and the Tillicum service
both have a module called `app`, and running them together loads the wrong one.

## Good to know

- **Answers can be wrong.** The syllabus and the instructor have the last word.
- **A student is their browser.** Clearing cookies or changing devices makes
  them a new student, and nothing can link the two. That is what we give up for
  not storing who they are.
- **Nothing removes personal details from what people type** in questions and
  comments, so ask students to leave them out.
- **The server writes one answer at a time.** With nothing cached, about three
  students can ask at the same moment before the next ones are told it is busy.
  That is why answers are written and saved before class; see
  [Get ready for class](docs/guides/get-ready-for-class.md).
- **A forgotten staff password** needs an administrator, who makes a new link
  on the People page. The site cannot send email.
- **A new model never goes live by itself.** Somebody installs it and presses
  **Give to class**.
