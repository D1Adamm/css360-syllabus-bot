import type { CourseModelRequest, TrainingRun } from '../../types';

const STATES: Record<TrainingRun['state'], string> = {
  queued: 'Waiting to be started',
  claimed: 'Being started',
  submitted: 'Sent to the training computer',
  training: 'Training',
  succeeded: 'Trained',
  failed: 'Failed',
};

function when(value: string | undefined): string | null {
  const date = new Date(value ?? '');
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** The numbers and error texts of every run, for whoever has to look one up. */
export function RunDetails({ runs, request }: { runs: TrainingRun[]; request: CourseModelRequest | null }) {
  const problems = [request?.preparationError, request?.launchError, request?.failureMessage].filter(Boolean);
  if (runs.length === 0 && problems.length === 0) {
    return <p>Nothing has been trained from this page yet.</p>;
  }
  return (
    <>
      {problems.map((problem) => (
        <p key={problem}>{problem}</p>
      ))}
      {[...runs].reverse().map((run) => {
        const facts: [string, string | number | null | undefined][] = [
          ['State', /^superseded/i.test(run.error ?? '') ? 'Replaced by a newer run' : STATES[run.state]],
          ['Started', when(run.enqueuedAt)],
          ['Last heard from', when(run.updatedAt)],
          ['Approved questions', run.approvedExampleCount || null],
          ['Training examples', run.trainExamples || null],
          ['Kept aside for checking', run.validationExamples || null],
          ['Job', run.jobId ?? run.completion?.jobId],
          ['Error', run.completion?.error ?? run.error],
          ['Failed at', run.completion?.failureStage],
          ['Training loss', run.completion?.trainLoss?.toFixed(3)],
          ['Checking loss', run.completion?.evalLoss?.toFixed(3)],
          ['Data fingerprint', run.datasetSha256],
        ];
        return (
          <section key={run.runId} className="run">
            <h3>{run.runId}</h3>
            <dl className="facts">
              {facts
                .filter(([, value]) => value !== null && value !== undefined && value !== '')
                .map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
            </dl>
          </section>
        );
      })}
    </>
  );
}
