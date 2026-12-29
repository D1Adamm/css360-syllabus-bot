import { useEffect, useRef, useState } from 'react';
import { RunDetails } from '../../components/model/RunDetails';
import { TrainingSteps, type StepStage } from '../../components/model/TrainingSteps';
import { Button, LinkButton } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { ErrorState } from '../../components/ui/ErrorState';
import { Icon } from '../../components/ui/Icon';
import { animate } from '../../components/ui/motion';
import { useCourseId } from '../../context/CourseContext';
import { useSession } from '../../context/SessionContext';
import { isAdmin } from '../../context/session';
import { useCourseTraining } from '../../hooks/useCourseTraining';
import { declineModelVersion } from '../../lib/dbApi';
import { activateCourseModelVersion } from '../../lib/courseModelDb';
import { createCourseModelRequest, DuplicateModelRequestError } from '../../lib/courseModelRequestDb';
import {
  describeFailure,
  netIdOf,
  trainCourse,
  versionNumber,
  type TrainingFacts,
  type TrainingView,
} from '../../lib/courseTraining';
import { toUserMessage } from '../../lib/errorMessages';
import { resolveExampleStatus } from '../../lib/exampleCounts';
import { RECOMMENDED_APPROVED_EXAMPLES } from '../../lib/modelStatus';
import { InsufficientApprovedExamplesError, TooLongToTrainError } from '../../lib/prepareTrainingData';
import { toCourseQuestions } from '../../lib/questionList';
import { professorCoursePath } from '../../lib/roleRoutes';
import { DuplicateTrainingRunError } from '../../lib/trainingRunDb';
import type { CourseModelVersion } from '../../types';

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function day(value: string | undefined): string | null {
  const date = new Date(value ?? '');
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString(undefined, { dateStyle: 'long' });
}

/** What a version was trained on, in questions when that is known. */
function trainedOn(version: CourseModelVersion): string | null {
  const questions = version.provenance?.approvedExampleCount;
  if (questions) {
    return plural(questions, 'question');
  }
  return version.trainingExampleCount ? plural(version.trainingExampleCount, 'example') : null;
}

function headingFor({ inUse, ready, stage }: TrainingView): string {
  if (inUse) {
    return `The class is using version\u00a0${versionNumber(inUse.version)} of the course model`;
  }
  if (ready) {
    return `Version ${versionNumber(ready.version)} is trained, and the class does not have it yet`;
  }
  return stage === 'waiting' || stage === 'training'
    ? 'The first course model is on its way'
    : 'This course has no model yet';
}

function problemText(error: unknown, facts: TrainingFacts, admin: boolean): string {
  if (error instanceof TooLongToTrainError) {
    const numbers = toCourseQuestions(facts.questions ?? [])
      .filter((question) => error.questionIds.includes(question.id))
      .map((question) => question.number);
    return numbers.length > 0
      ? `${numbers.length === 1 ? 'Question' : 'Questions'} ${numbers.join(', ')} ${numbers.length === 1 ? 'is' : 'are'} too long to train on. Shorten ${numbers.length === 1 ? 'it' : 'them'} on the Questions page, then train again.`
      : `${error.message} Shorten or reject the longest ones, then train again.`;
  }
  if (error instanceof InsufficientApprovedExamplesError) {
    return error.message;
  }
  if (error instanceof DuplicateTrainingRunError || error instanceof DuplicateModelRequestError) {
    return 'Somebody else started this a moment ago. The page now shows theirs.';
  }
  return toUserMessage(error, { audience: admin ? 'admin' : 'professor', context: 'admin-operation' }).message;
}

/**
 * The model the class is using, and the way to the next one.
 *
 * A professor asks for training. An administrator trains, and everything that
 * can be done for them is: what is left is one line to paste, which the page
 * fills in. Nothing reaches the class until Give to class.
 */
export function ModelPage() {
  const courseId = useCourseId();
  const { session } = useSession();
  const admin = isAdmin(session);
  const { state, refresh } = useCourseTraining(courseId, admin);
  const [sure, setSure] = useState(false);
  const [giving, setGiving] = useState<CourseModelVersion | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const nextRef = useRef<HTMLElement>(null);

  const stage = state.status === 'ready' ? state.view.stage : null;
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const now = `${stage} ${sure}`;
    if (stage && shown.current && shown.current !== now) {
      animate(nextRef.current, [{ opacity: 0.3 }, { opacity: 1 }]);
    }
    shown.current = stage && now;
  }, [stage, sure]);

  if (state.status === 'loading') {
    return (
      <p className="ui-text-muted" role="status" data-loading>
        Loading the course model…
      </p>
    );
  }
  if (state.status === 'error') {
    return (
      <ErrorState
        title="The course model could not be loaded"
        message="Nothing about it has changed. Try again in a moment."
        onRetry={() => void refresh()}
      />
    );
  }

  const { facts, view } = state;
  const { inUse, ready, approved, fresh, missing } = view;
  const approvedQuestions = (facts.questions ?? []).flatMap((one) =>
    resolveExampleStatus(one) === 'approved' && one.question ? [one.question] : [],
  );
  const keeps = inUse
    ? `The class keeps version ${versionNumber(inUse.version)} until `
    : null;

  async function act(work: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(problemText(error, facts, admin));
    }
    await refresh();
    setBusy(false);
    setSure(false);
    setGiving(null);
  }

  const train = () => act(() => trainCourse(courseId, approved ?? 0));
  const ask = () => act(() => createCourseModelRequest(courseId, approved ?? 0));

  const trainButton = (label: string, variant: 'primary' | 'secondary' = 'primary') => (
    <Button variant={variant} onClick={() => { setProblem(null); setSure(true); }}>
      {label}
    </Button>
  );
  const askButton = (label: string) => (
    <Button variant="primary" loading={busy} onClick={() => void ask()}>
      {label}
    </Button>
  );

  /** Since the last training, in one sentence. */
  const news =
    approved === null
      ? 'The approved questions could not be counted. Reload the page to try again.'
      : view.inUse || view.ready || view.run
        ? `${plural(fresh ?? 0, 'approved question')} ${fresh === 1 ? 'is' : 'are'} new or changed since the last training.`
        : `${plural(approved, 'question')} ${approved === 1 ? 'is' : 'are'} approved, which is enough to train on.`;

  function next(): { title: string; body: React.ReactNode } {
    const title = `Version ${ready ? versionNumber(ready.version) : view.nextNumber}`;

    if (admin && sure) {
      const old = view.run && view.stage === 'waiting';
      return {
        title: `Version ${view.nextNumber}`,
        body: (
          <>
            <p className="lead">
              Train on all {approved} approved questions?
              {fresh !== null && fresh > 0 && fresh < (approved ?? 0) ? ` ${fresh} of them ${fresh === 1 ? 'is' : 'are'} new or changed.` : ''}
              {old ? ' This replaces the training that is waiting to be started.' : ''}
              {keeps ? ` ${keeps}you give them the new one.` : ''}
            </p>
            <div className="next__actions">
              <Button variant="primary" loading={busy} loadingLabel="Preparing the questions…" onClick={() => void train()}>
                Start training
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => setSure(false)}>
                Not now
              </Button>
            </div>
          </>
        ),
      };
    }

    if (view.stage === 'waiting' || view.stage === 'training' || view.stage === 'install' || view.stage === 'give') {
      if (!admin) {
        return {
          title,
          body: (
            <p className="lead">
              {ready
                ? `It is trained. ${keeps ? `${keeps}an admin gives them the new one.` : 'An admin will give it to the class.'}`
                : `Training has started. ${keeps ? `${keeps}the new one is ready.` : 'There is nothing else for you to do.'}`}
            </p>
          ),
        };
      }
      if (view.startOver) {
        return {
          title,
          body: (
            <>
              <p className="lead">
                {view.startOver === 'silent'
                  ? 'Nothing has been heard from this training for hours. It has probably stopped.'
                  : 'The questions were prepared again after this training was set up, so it can no longer start.'}
              </p>
              {trainButton('Start over')}
            </>
          ),
        };
      }
      return {
        title,
        body: (
          <>
            <TrainingSteps
              courseId={courseId}
              stage={view.stage as StepStage}
              view={view}
              approvedQuestions={approvedQuestions}
              netId={netIdOf(session?.user?.email)}
              onInstalled={() => void refresh()}
              onGive={() => { setProblem(null); setGiving(ready); }}
              onKeep={() => ready && void act(() => declineModelVersion(courseId, ready.version))}
              busy={busy && giving === null}
            />
            {view.stage !== 'training' && (fresh ?? 0) > 0 && (
              <div className="next__note">
                <p>{plural(fresh ?? 0, 'approved question')} {fresh === 1 ? 'is' : 'are'} new or changed since these were prepared.</p>
                {trainButton(view.stage === 'waiting' ? 'Prepare them again' : `Train version ${view.nextNumber}`, 'secondary')}
              </div>
            )}
          </>
        ),
      };
    }

    if (view.stage === 'asked' && !admin) {
      return {
        title,
        body: <p className="lead">You asked for training. An admin will start it, and there is nothing else for you to do.</p>,
      };
    }

    if (missing > 0 && approved !== null) {
      return {
        title,
        body: (
          <>
            <p className="lead">
              Training needs {RECOMMENDED_APPROVED_EXAMPLES} approved questions. This course has {approved}, so {missing} more to go.
            </p>
            <LinkButton variant="primary" to={professorCoursePath(courseId, 'examples')}>
              Review questions
            </LinkButton>
          </>
        ),
      };
    }

    if (view.stage === 'failed') {
      return {
        title,
        body: (
          <>
            <p className="lead">
              The last training did not finish.{' '}
              {admin ? describeFailure(view.run) : 'The approved questions are safe, and an admin can see what went wrong.'}
            </p>
            {admin ? trainButton('Train again') : askButton('Ask again')}
          </>
        ),
      };
    }

    if (view.stage === 'asked') {
      return {
        title,
        body: (
          <>
            <p className="lead">
              {facts.request?.status === 'requested'
                ? `Training was asked for on ${day(facts.request.requestedAt)}. ${news}`
                : `The questions were prepared, but training was not started. ${news}`}
            </p>
            {trainButton('Train this course')}
          </>
        ),
      };
    }

    if (fresh === 0) {
      return {
        title: 'Nothing to train',
        body: (
          <>
            <p className="lead">
              {view.declined && inUse
                ? `The class keeps version ${versionNumber(inUse.version)}. Version ${versionNumber(view.declined.version)} is under Other versions, in case you change your mind. Train again after you approve more questions.`
                : 'The model has every approved question. Train again after you approve more.'}
            </p>
            {admin && trainButton('Train again anyway', 'secondary')}
          </>
        ),
      };
    }

    return {
      title,
      body: (
        <>
          <p className="lead">{news}</p>
          {approved !== null && (admin ? trainButton('Train this course') : askButton('Ask for training'))}
        </>
      ),
    };
  }

  const card = next();
  const notServed = inUse && facts.servable && !facts.servable.includes(inUse.version);
  const inUseFacts: [string, string | null][] = inUse
    ? [['Trained on', trainedOn(inUse)], ['Finished', day(inUse.createdAt)]]
    : [];

  return (
    <div className="model">
      <h1 className="ui-page-header__title">{headingFor(view)}</h1>

      <div className="versions" data-single={!inUse || undefined} data-checking={(admin && inUse && view.stage === 'give') || undefined}>
        {inUse && (
          <section className="version version--now" aria-label="In class now">
            <p className="version__when">In class now</p>
            <h2>Version {versionNumber(inUse.version)}</h2>
            <dl className="facts">
              {inUseFacts.map(([label, value]) => value && (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {admin && (notServed || facts.servable === null) && (
              <p className="version__problem">
                {notServed
                  ? 'The class server does not have this version loaded, so the Fine-Tuned answers fail.'
                  : 'It is not answering right now, so the Fine-Tuned answers fail.'}
              </p>
            )}
          </section>
        )}

        <section className="version" ref={nextRef} aria-label="Next">
          <p className="version__when">Next</p>
          <h2>{card.title}</h2>
          {card.body}
          {view.tooLong > 0 && !problem && !view.ready && (
            <p className="version__problem">
              {plural(view.tooLong, 'question was', 'questions were')} too long to train on the last time. Shorten or
              reject the longest ones first.
            </p>
          )}
          <p className="version__problem" role="alert">
            {problem}
          </p>
        </section>
      </div>

      <div className="model__more">
        {view.others.length > 0 && (
          <details className="more">
            <summary>
              <Icon name="next" size={16} />
              Other versions
            </summary>
            <ul className="more__body older">
              {view.others.map((version) => (
                <li key={version.version}>
                  <p>
                    <b>Version {versionNumber(version.version)}</b>
                    {[trainedOn(version) && `, trained on ${trainedOn(version)}`, day(version.createdAt) && `, ${day(version.createdAt)}`]}
                  </p>
                  {admin && facts.servable?.includes(version.version) && (
                    <Button variant="secondary" size="sm" onClick={() => { setProblem(null); setGiving(version); }}>
                      Give to class
                      <span className="ui-visually-hidden">, version {versionNumber(version.version)}</span>
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
        {admin && (
          <details className="more">
            <summary>
              <Icon name="next" size={16} />
              Run details
            </summary>
            <div className="more__body">
              <RunDetails runs={facts.runs ?? []} request={facts.request} />
            </div>
          </details>
        )}
      </div>

      <ConfirmDialog
        open={giving !== null}
        title={`Give version ${giving ? versionNumber(giving.version) : ''} to the class?`}
        description={
          inUse
            ? `The Fine-Tuned answers come from it right away. You can give them version ${versionNumber(inUse.version)} back later.`
            : 'The Fine-Tuned answers come from it right away.'
        }
        confirmLabel="Give to class"
        cancelLabel="Not now"
        busy={busy}
        onCancel={() => setGiving(null)}
        onConfirm={() => giving && void act(() => activateCourseModelVersion(courseId, giving.version))}
      />
    </div>
  );
}
