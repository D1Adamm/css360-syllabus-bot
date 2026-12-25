import { assertValidCourseId } from './courseId';
import { updateCourseModelRequest } from './courseModelRequestDb';
import { ApiError, enqueueTrainingRun, retryTrainingRun } from './api';
import type { EnqueueTrainingRunBody } from './api';
import { refreshTrainingData } from './prepareTrainingData';
import {
  DuplicateTrainingRunError,
  fetchCourseTrainingRuns,
  findActiveTrainingRun,
} from './trainingRunDb';
import type {
  CourseModelRequest,
  CourseModelRequestPreparation,
  TrainingMode,
  TrainingRun,
} from '../types';

/**
 * Queueing a prepared request for training.
 *
 * The browser's durable responsibility ends here. It asks the backend to write
 * a `queued` run and a pointer to it, and that is all: it does not reach a
 * cluster, hold a connection open, or wait for anything. Whoever runs the queue
 * on the cluster has logged in normally, with the usual two-factor prompt, and
 * claims the work from the same `training_runs` table.
 *
 * That is the whole reason this replaced the direct launch path. Submitting a
 * job from a web request needed a non-interactive session to a machine that
 * deliberately does not offer one, so the button could only ever be disabled.
 * A queue entry needs nothing interactive at all.
 *
 * The request's status is left at `preparing`. Nothing is training — a run is
 * waiting to be picked up — and telling a professor otherwise would be a lie
 * they read directly on their own page.
 */

export class TrainingNotPreparedError extends Error {
  constructor() {
    super('This request has no prepared training data yet.');
    this.name = 'TrainingNotPreparedError';
  }
}

/** Whether an admin should be offered a Queue training control. */
export function canQueueTraining(
  request: CourseModelRequest | null,
  runs: TrainingRun[] = [],
): boolean {
  if (!request) {
    return false;
  }

  return (
    request.status === 'preparing' &&
    Boolean(request.preparation) &&
    findActiveTrainingRun(runs) === null
  );
}

/**
 * Ask the backend to queue a run for the data one preparation recorded.
 *
 * The backend answers 409 for two different things. Without a code it is a
 * second outstanding run for the course. With one (`dataset_changed`,
 * `dataset_not_prepared`) the prepared files are not what was recorded, and its
 * message says what to do; calling that a duplicate named a run that did not
 * exist and hid the way out.
 */
async function enqueuePreparedRun(
  courseId: string,
  mode: TrainingMode,
  preparation: CourseModelRequestPreparation,
): Promise<TrainingRun> {
  const body: EnqueueTrainingRunBody = {
    mode,
    // The reference the preparation stage recorded, not anything absolute a
    // machine reported.
    datasetRef: preparation.datasetRef,
    approvedExampleCount: preparation.sourceApprovedExampleCount,
    trainExamples: preparation.trainExamples,
    validationExamples: preparation.validationExamples,
  };

  try {
    const queued = await enqueueTrainingRun(courseId, body);
    return { ...(queued.run as object), runId: queued.runId } as TrainingRun;
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && !error.code) {
      throw new DuplicateTrainingRunError();
    }
    throw error;
  }
}

export interface QueueTrainingResult {
  run: TrainingRun;
}

export async function queueTrainingForRequest(
  courseId: string,
  request: CourseModelRequest | null,
  mode: TrainingMode = 'full',
): Promise<QueueTrainingResult> {
  assertValidCourseId(courseId);

  if (!request || request.status !== 'preparing' || !request.preparation) {
    throw new TrainingNotPreparedError();
  }

  // A cheap pre-check so the common duplicate is refused before a write is
  // attempted. It is not the guard — the backend's conditional INSERT decides
  // atomically, because anything read here can be stale by the time the write
  // lands.
  const existing = await fetchCourseTrainingRuns(courseId);
  if (findActiveTrainingRun(existing) !== null) {
    throw new DuplicateTrainingRunError();
  }

  const run = await enqueuePreparedRun(courseId, mode, request.preparation);

  /*
   * Point the request at the run.
   *
   * A pointer and nothing more. The status stays `preparing` — the run is
   * queued, not training — and clearing `launchError` removes a message about
   * a route that no longer exists.
   */
  await updateCourseModelRequest(courseId, {
    currentRunId: run.runId,
    launchError: '',
  });

  return { run };
}


/* ------------------------------------------------------------------------ *
 * Training a new version of a model that already exists
 *
 * `canQueueTraining` requires `status === 'preparing'`, which is right for the
 * first model a course ever gets and wrong for every one after it. Once a run
 * succeeds the request is `ready` — terminal — so the Queue training control
 * disappears and there is no supported way to train again. That is the gap
 * this closes.
 *
 * Deliberately not `retryTrainingForRequest`. Retry is disaster recovery: it
 * *retires* the run the course is waiting on and queues a replacement for work
 * that never produced a model. Using it here would supersede a run that
 * succeeded, rewriting a good piece of history as `failed` to get a side
 * effect. A retrain supersedes nothing — the previous run stays `succeeded`,
 * its model version stays registered, and a new run is queued alongside it.
 *
 * The data is always prepared again first. It used to be reused as it was, so
 * examples approved since the last model were left out of the next one without a
 * word, and a whole training run could return the model the course already had.
 * ------------------------------------------------------------------------ */

/** Requests that are finished with, and so free to start something new. */
const TERMINAL_REQUEST_STATUSES: readonly CourseModelRequest['status'][] = [
  'ready',
  'failed',
];

/**
 * Whether an admin should be offered a Train new version control.
 *
 * A finished request and no active run. The second is the one that matters: it
 * is the same rule `canQueueTraining` applies and the same rule the
 * backend enforces atomically on the insert, so a course can never end up with
 * two runs competing for one course's queue slot.
 */
export function canQueueNewVersion(
  request: CourseModelRequest | null,
  runs: TrainingRun[] = [],
): boolean {
  if (!request || !TERMINAL_REQUEST_STATUSES.includes(request.status)) {
    return false;
  }
  return findActiveTrainingRun(runs) === null;
}

/**
 * How many approved examples the course's last finished model was trained from,
 * or null when no finished run recorded it.
 */
export function lastTrainedExampleCount(runs: TrainingRun[]): number | null {
  const trained = runs.filter((run) => run.state === 'succeeded').at(-1);
  return trained && trained.approvedExampleCount > 0 ? trained.approvedExampleCount : null;
}

export interface QueueNewVersionResult extends QueueTrainingResult {
  /** What the new run will train on. */
  preparation: CourseModelRequestPreparation;
}

/**
 * Queue a fresh run for a course that already has a finished model.
 *
 * The training data is prepared from everything approved now, then the run is
 * queued for exactly that data. The duplicate check comes first, so a course with
 * a run waiting keeps the data that run is pinned to.
 *
 * Everything that exists is preserved. The previous run keeps its state, its
 * job id and its history; the registered model version keeps serving until a
 * new one is registered and deliberately published. Besides the prepared data, the
 * only writes are a new `training_runs` row and the request pointer that has to
 * move with it.
 *
 * That pointer is not optional bookkeeping. Every cluster callback is checked
 * against `currentRunId` — a report from a run the request does not point at is
 * refused as superseded. Leaving it on the old run would make the new run's own
 * submission and completion callbacks 409, so the retrain would train and then
 * be unable to say so.
 *
 * The request status is left alone. It is `ready`, and it is still true: the
 * professor has a model, and it keeps working while a new one is built. The
 * cluster moves it to `training` when a job actually exists.
 */
export async function queueNewVersionForRequest(
  courseId: string,
  request: CourseModelRequest | null,
  mode: TrainingMode = 'full',
): Promise<QueueNewVersionResult> {
  assertValidCourseId(courseId);

  if (!request || !TERMINAL_REQUEST_STATUSES.includes(request.status)) {
    throw new TrainingNotPreparedError();
  }

  // A cheap pre-check, not the guard. The backend's conditional INSERT decides
  // atomically, because anything read here can be stale by the time it lands.
  const existing = await fetchCourseTrainingRuns(courseId);
  if (findActiveTrainingRun(existing) !== null) {
    throw new DuplicateTrainingRunError();
  }

  const { preparation } = await refreshTrainingData(courseId);
  const run = await enqueuePreparedRun(courseId, mode, preparation);

  await updateCourseModelRequest(courseId, {
    currentRunId: run.runId,
    launchError: '',
  });

  return { run, preparation };
}


/* ------------------------------------------------------------------------ *
 * Retrying a stale run
 *
 * A run reaches `submitted`, the cluster finishes the job, and no completion
 * callback ever lands. The request still says `training` and the run still
 * says `submitted`, so `canQueueTraining` refuses a replacement — correctly,
 * because outstanding work is exactly what it is there to block. Retry is the
 * way out: it retires the stale run and queues a fresh one against the same
 * prepared dataset.
 *
 * The decision below is advisory. It decides whether to *offer* the control;
 * the backend decides, under a row lock, whether the action happens. The two
 * agree deliberately, and where they disagree the backend wins.
 * ------------------------------------------------------------------------ */

/** Terminal, so nothing is running and nothing can report. */
const RETRYABLE_RUN_STATES: readonly TrainingRun['state'][] = ['failed'];

/**
 * States where a cluster job may still exist.
 *
 * Neither the browser nor the backend can see Slurm, so neither can tell a
 * lost callback from a running job. Silence is the only evidence there is:
 * a healthy job's own callbacks are what would have moved `updatedAt`.
 */
const LIVE_JOB_RUN_STATES: readonly TrainingRun['state'][] = [
  'submitted',
  'training',
];

/** Six hours, matching `SUBMITTED_STALE_AFTER_SECONDS` on the backend. */
const SUBMITTED_STALE_AFTER_MS = 6 * 60 * 60 * 1000;

/** True when nothing can be said to hold this run any more. */
function claimHasExpired(run: TrainingRun, now: Date): boolean {
  if (!run.claim) {
    return true;
  }
  const expiresAt = Date.parse(run.claim.expiresAt);
  return Number.isNaN(expiresAt) || expiresAt <= now.getTime();
}

/**
 * The run a retry would act on: the one the request points at, or the course's
 * active run when that one has ended. The same choice the backend makes; the
 * pointer alone misses a run that was queued but never written to the request.
 *
 * Falls back to the newest run only when the request carries no pointer, which
 * is the shape of a request queued before `currentRunId` was written.
 */
export function findRetryTargetRun(
  request: CourseModelRequest | null,
  runs: TrainingRun[] = [],
): TrainingRun | null {
  if (!request) {
    return null;
  }
  const named = runs.find((run) => run.runId === request.currentRunId) ?? null;
  const active = findActiveTrainingRun(named ? [named] : []) ?? findActiveTrainingRun(runs);
  if (active || request.currentRunId) {
    return active ?? named;
  }
  return runs.length > 0 ? (runs[runs.length - 1] ?? null) : null;
}

/**
 * Whether a waiting run can no longer train as queued.
 *
 * Either a worker has already put it back with a reason, or it is pinned to a
 * dataset digest that the request's latest preparation no longer matches (the
 * data was re-prepared under it). Mirrors the backend's
 * `training_run_retry_block`.
 */
export function waitingRunIsOutOfDate(
  request: CourseModelRequest | null,
  run: TrainingRun,
): boolean {
  const prepared = request?.preparation?.datasetSha256;
  return (
    run.state === 'queued' &&
    (Boolean(run.error) ||
      Boolean(run.datasetSha256 && prepared && run.datasetSha256 !== prepared))
  );
}

/**
 * Whether an admin should be offered a Retry training control.
 *
 * Conservative about `queued` and `claimed` for the same reason the backend is:
 * a queued run is already what a retry would produce, and a claimed run is
 * being worked on right now. An expired lease is the one claimed case that can
 * be *proved* stale, and it is the same evidence a worker uses to retake work.
 */
export function canRetryTraining(
  request: CourseModelRequest | null,
  runs: TrainingRun[] = [],
  now: Date = new Date(),
): boolean {
  const run = findRetryTargetRun(request, runs);
  if (!request || !run) {
    return false;
  }

  // Nothing to point a replacement job at.
  if (!run.datasetRef && !request.preparation?.datasetRef) {
    return false;
  }

  if (RETRYABLE_RUN_STATES.includes(run.state)) {
    return true;
  }

  // A healthy queued run is exactly what a retry would produce; one that is out
  // of date is not, and its replacement would be queued for the current data.
  if (run.state === 'queued') {
    return waitingRunIsOutOfDate(request, run);
  }

  if (LIVE_JOB_RUN_STATES.includes(run.state)) {
    const updatedAt = Date.parse(run.updatedAt || run.enqueuedAt);
    // An unreadable timestamp is treated as stale, matching the backend: a run
    // nothing can date is one nothing has reported against in a readable way.
    return (
      Number.isNaN(updatedAt) ||
      now.getTime() - updatedAt >= SUBMITTED_STALE_AFTER_MS
    );
  }

  return run.state === 'claimed' && claimHasExpired(run, now);
}

export interface RetryTrainingResult {
  run: TrainingRun;
  supersededRunId: string;
}

/**
 * Ask the backend to retire the current run and queue its replacement.
 *
 * One call, one transaction. Nothing about which run is retired or what the
 * replacement inherits is computed here — sending that from a browser would be
 * sending state that was already stale when it was read.
 */
export async function retryTrainingForRequest(
  courseId: string,
): Promise<RetryTrainingResult> {
  assertValidCourseId(courseId);

  const response = await retryTrainingRun(courseId);
  const run = {
    ...(response.run as object),
    runId: response.runId,
  } as TrainingRun;

  return { run, supersededRunId: response.supersededRunId };
}

export interface ReplaceWaitingRunResult extends RetryTrainingResult {
  preparation: CourseModelRequestPreparation;
}

/**
 * Prepare a course's training data again and replace the run waiting on it.
 *
 * A waiting run is pinned to the exact files it was queued with, so changing
 * them breaks it: the cluster refuses it, after someone has signed in to run the
 * queue. Every control that changes the data goes through here while a run is
 * waiting, so the two always move together. If there are too few approved
 * examples nothing has been written and the waiting run is untouched.
 */
export async function prepareAndReplaceWaitingRun(
  courseId: string,
): Promise<ReplaceWaitingRunResult> {
  const { preparation } = await refreshTrainingData(courseId);
  return { ...(await retryTrainingForRequest(courseId)), preparation };
}
