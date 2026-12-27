# Documentation

Start with the [README](../README.md) for what this is and how to run it on your
computer.

## Guides: how to do a job

| Guide | When you need it |
| --- | --- |
| [Update the site](guides/update-the-site.md) | New code is ready to go live, or has to come back off |
| [Train a model](guides/train-a-model.md) | A course needs its own model, or a newer one |
| [Get ready for class](guides/get-ready-for-class.md) | The day before and the half hour before a class |
| [Fix a problem](guides/fix-a-problem.md) | Something doesn't work |
| [Set up a server](guides/set-up-a-server.md) | Starting on a new machine |

## Reference: how it works

| Page | What it explains |
| --- | --- |
| [Architecture](architecture.md) | How a question is answered, how courses are kept apart, who may do what |
| [Data model](data-model.md) | Every table and field |
| [Cached answers](classroom-preparation.md) | What is stored before class, and when it stops being used |
| [Classroom capacity](classroom-capacity.md) | Why only so many students fit at once, with measurements |
| [Classroom GPU mode](classroom-gpu-mode.md) | Using a Tillicum graphics card for a class, in full detail |
| [Tillicum operations](tillicum-operations.md) | Training in detail, the emergency fallback, secrets |
| [Templates](templates/README.md) | Copies of the live server's settings files, without passwords |
| [Backend](../backend/README.md) | Its settings, API groups, database changes and scripts |
| [Training](../training/README.md) | Training settings and data format |
| [Fine-tuned service](../training/inference_service/README.md) | The program that serves the course models |
| [Remaining work](remaining-work.md) | What is unfinished, and what was left out on purpose |

## Research records

| Page | What it records |
| --- | --- |
| [CSS 360 model evolution](css360-model-evolution.md) | How each CSS 360 model was trained and how they compared |
| [CSS 360 benchmark endpoint](css360-benchmark-endpoint.md) | The controlled benchmark and how to run it |
| [Evaluation](../evaluation/README.md) | The question sets, runners and saved results |

## History

Dated records of what was tested or deployed. Don't follow them as steps.

| Page | What it records |
| --- | --- |
| [Verification history](history/verification-history.md) | What was seen working on the live server, and when |
| [Workflows, 2026-10-31](history/workflows.md) | How far each part had been checked by then |
| [Cached answers: first measurements](history/answer-cache-phase0.md) | What was measured before building them |
| [Cached answers: the test copy](history/answer-cache-vm-test.md) | How they were tried next to the live site |
| [Cached answers: going live](history/answer-cache-deployment.md) | The deployment of 2026-12-25 |
