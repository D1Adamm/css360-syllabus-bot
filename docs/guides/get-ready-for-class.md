# Get ready for class

What to do before a class uses the site, so students get answers at once instead
of waiting in line.

The class server writes one answer at a time, and every question needs four,
which takes about half a minute. If thirty students ask thirty different
questions at once, the last of them waits about fifteen minutes. So the main job is to have the likely questions answered
before anyone arrives. The site calls that **caching**.

## The day before

1. Open the course's **Class** page. The top says "ready for class" or lists
   what is left, with a link to fix each thing.
2. **Cache the answers.** Under **Cache answers before class**, pick the
   questions students are likely to ask, then press **Cache N questions**. Only
   pick questions you want used in class. It takes about 25 seconds a question,
   so 20 questions take around 10 minutes. You can close the page.
3. **Make the class code** if there isn't one, under **How students join**.
4. Ask one question on the course's **Ask** page and read all four answers.

Cache again if you replaced the syllabus or gave the class a new model since
the last time. The old answers stop being used by themselves, and the Class
page says how many are left to do.

> A cached answer is used when a student types the same question. Capital
> letters, extra spaces and the final punctuation don't matter, but different
> words do: "When is Homework 2 due?" and "When's HW2 due?" are two questions.
> Approved questions with cached answers also show first among the suggestions
> students can click, and while somebody types, a cached question close to
> theirs comes first. The more you cache, up to 50, the less anybody waits.

## Half an hour before

An administrator signs in to the class server (`ssh <your UW NetID>@aiswe.uwb.edu`,
then `cd ~/css360-syllabus-bot`) and checks that everything is running:

```bash
./scripts/aiswe_finetuned.sh check; ./scripts/classroom_gpu_mode.sh status
```

No line should say FAIL. After those comes `MODE: VM (normal)`, `backend ok` and
`fine-tuned ok`. If something is wrong, go to [Fix a problem](fix-a-problem.md).

Then load the models into memory, so the first students don't wait for that. Use
the model name that `check` printed for this course, such as `css360d-v1:latest`:

```bash
backend/.venv/bin/python scripts/warm_classroom_models.py --base-model llama3.2:3b --finetuned-model <model name> --keep-alive 4h
```

Only one course's model fits at a time. With two classes in a row, run it again
for the second course in between.

## In class

- Put the join page and the class code on the board. Students go to
  [aiswe.uwb.edu/join](https://aiswe.uwb.edu/join).
- Start with a cached question that everybody asks. It comes back in a second or
  two.
- For their own questions, have half the room ask and then the other half.
- Students whose question isn't cached are told how many people are ahead and
  about how long it takes. They keep their place as long as the page stays open.
- "Busy right now" is rare. Trying again in a minute works.
- Don't update the site or restart anything on the server until class is over.

The Class page counts who has joined and how many ratings are in. To watch
answers being written, on the class server:

```bash
journalctl --user-unit aiswe-backend -f | grep ' generation '
```

## For a big class: use a graphics card for the day

If many students will ask their own questions, a Tillicum graphics card can
write all four answers much faster. It is optional, takes about half an hour to
set up, and needs somebody with a Tillicum account. If the card stops working or
its time runs out, the site goes back to the class server by itself.

While it is on, cached answers are not used; every answer is written fresh.

**The first time for each new model version,** copy it to where the graphics
card looks for it. Do this on Tillicum, after the version is
[installed on the class server](train-a-model.md#4-install-it):

```bash
./training/promote_qlora_adapter.sh --course <course id> --version <version> /gpfs/projects/simswe/$USER/training_outputs/<folder from the Model page>
```

This also makes it the version the class gets.

**1. Start it on Tillicum, 30 minutes before class.**

```bash
ssh <your UW NetID>@tillicum.hyak.uw.edu
```
```bash
cd /gpfs/projects/simswe/$USER/css360-syllabus-bot && git pull --ff-only origin main
```
```bash
SERVICE_QOS=normal ./training/start_finetuned_service.sh --hours 3
```

Ask for enough hours to cover the class and the setup. Wait for
`Fine-tuned service READY`, and check that your course is in the list under it.
Ignore the `start_finetuned_tunnel.sh` command it prints; that one is for
emergencies. If it says it is waiting for a node, the cluster is full: teach on
the class server instead.

**2. Switch the site over, on the class server.** It asks for your administrator
password on the site, then your UW password and Duo.

```bash
./scripts/classroom_gpu_mode.sh start --course <course id> --admin-email <your email>
```

It checks everything first and ends with `CLASSROOM GPU MODE ACTIVE`. If any
line says FAIL, nothing changed and the class runs on the class server as usual.

**3. During class,** this says how the card is doing and how many minutes are
left:

```bash
./scripts/classroom_gpu_mode.sh status
```

**4. After class, switch back** and give the graphics card back:

```bash
./scripts/classroom_gpu_mode.sh stop --course <course id> --admin-email <your email> --cancel-job
```

It ends with `VM MODE ACTIVE`. Do this even if the site already switched back by
itself, because the card stays reserved until you do.

If something goes wrong in the middle, see
[Graphics card problems](fix-a-problem.md#graphics-card-problems). How it all
works is in [Classroom GPU mode](../classroom-gpu-mode.md).

## More

- [Classroom capacity](../classroom-capacity.md): why the server is limited, and
  the measurements
- [Cached answers](../classroom-preparation.md): exactly what is stored and when
  it stops being used
