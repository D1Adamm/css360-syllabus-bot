import type { ReactNode } from 'react';
import { installCommands, startCommand, versionNumber, type TrainingView } from '../../lib/courseTraining';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { CheckAnswers } from './CheckAnswers';
import { Command } from './Command';

const AT = { waiting: 1, training: 2, install: 3, give: 4 } as const;

export type StepStage = keyof typeof AT;

/** From approved questions to a model in class, and which part is next. */
export function TrainingSteps({
  courseId,
  stage,
  view,
  approvedQuestions,
  onGive,
}: {
  courseId: string;
  stage: StepStage;
  view: TrainingView;
  /** Their wording, to say when a test question is one of them. */
  approvedQuestions: string[];
  onGive: () => void;
}) {
  const at = AT[stage];
  const version = view.ready?.version ?? `v${view.nextNumber}`;
  const questions = view.run?.approvedExampleCount;
  const steps: { title: string; body?: ReactNode }[] = [
    {
      title: 'Questions prepared',
      body: questions ? <p>{questions} approved questions</p> : null,
    },
    {
      title: 'Start it on the training computer',
      body: at === 1 && (
        <>
          <p>Type this there. It is already filled in.</p>
          <Command label="start training">{startCommand(courseId)}</Command>
        </>
      ),
    },
    {
      title: 'Training',
      body: at === 2 && <p>You can close this page. It keeps going.</p>,
    },
    {
      title: 'Put it on the class server',
      body: at === 3 && (
        <>
          <p>
            Copy the trained folder <code>{view.ready?.artifactRef}</code> from the training computer
            to <code>{`~/model_artifacts/${courseId}/${version}/adapter`}</code> on the class server.
            Then type these there, one at a time.
          </p>
          {installCommands(courseId, version).map((command, index) => (
            <Command key={command} label={['install the model', 'connect it to the course', 'restart'][index]!}>
              {command}
            </Command>
          ))}
        </>
      ),
    },
    {
      title: 'Check the answers',
      body: at === 4 && <CheckAnswers courseId={courseId} approved={approvedQuestions} />,
    },
    {
      title: 'Give to class',
      body: (
        <>
          {view.inUse && (
            <p>The class keeps version {versionNumber(view.inUse.version)} until you press this.</p>
          )}
          <Button variant={at === 4 ? 'primary' : 'secondary'} disabled={at !== 4} onClick={onGive}>
            Give to class
          </Button>
        </>
      ),
    },
  ];

  return (
    <ol className="steps">
      {steps.map(({ title, body }, index) => (
        <li
          key={title}
          data-state={index < at ? 'done' : index === at ? 'now' : 'later'}
          aria-current={index === at ? 'step' : undefined}
        >
          <span className="steps__dot" aria-hidden="true">
            {index < at ? <Icon name="success" size={16} /> : index + 1}
          </span>
          <div className="steps__body">
            <h3>
              {title}
              {index < at && <span className="ui-visually-hidden">, done</span>}
            </h3>
            {body}
          </div>
        </li>
      ))}
    </ol>
  );
}
