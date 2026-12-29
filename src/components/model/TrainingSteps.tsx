import type { ReactNode } from 'react';
import { startCommand, versionNumber, type TrainingView } from '../../lib/courseTraining';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { CheckAnswers } from './CheckAnswers';
import { Command } from './Command';
import { InstallModel } from './InstallModel';

const AT = { waiting: 1, training: 2, install: 3, give: 4 } as const;

export type StepStage = keyof typeof AT;

/** From approved questions to a model in class, and which part is next. */
export function TrainingSteps({
  courseId,
  stage,
  view,
  approvedQuestions,
  netId,
  onInstalled,
  onGive,
  onKeep,
  busy,
}: {
  courseId: string;
  stage: StepStage;
  view: TrainingView;
  /** Their wording, to say when a test question is one of them. */
  approvedQuestions: string[];
  /** Whose name to sign in to the training computer with, when it is known. */
  netId: string | null;
  onInstalled: () => void;
  onGive: () => void;
  /** Keep the version in class instead. */
  onKeep: () => void;
  busy: boolean;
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
          <p>
            Paste this into Terminal on your computer
            {netId ? '' : ', with your own UW NetID in it'}. It asks for your UW password and Duo.
            Everything after that happens by itself, until the answers are ready for you to check.
          </p>
          <Command label="start training">{startCommand(courseId, netId)}</Command>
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
        <InstallModel courseId={courseId} version={version} view={view} netId={netId} onInstalled={onInstalled} />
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
            <p>The class keeps version {versionNumber(view.inUse.version)} until you press Give to class.</p>
          )}
          <div className="next__actions">
            <Button variant={at === 4 ? 'primary' : 'secondary'} disabled={at !== 4 || busy} onClick={onGive}>
              Give to class
            </Button>
            {at === 4 && view.inUse && (
              <Button variant="secondary" loading={busy} onClick={onKeep}>
                Keep version {versionNumber(view.inUse.version)}
              </Button>
            )}
          </div>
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
