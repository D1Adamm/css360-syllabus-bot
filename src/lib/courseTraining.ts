import type { CourseSeedReviewRecord } from './api';
import type { CourseModelRegistry, CourseModelRequest, CourseModelVersion, TrainingRun } from '../types';
import { getServingVersion, sortVersionsNewestFirst } from './courseModelDb';
import {
  createCourseModelRequest,
  DuplicateModelRequestError,
  fetchCourseModelRequest,
} from './courseModelRequestDb';
import { resolveExampleStatus } from './exampleCounts';
import { getModelReadiness } from './modelStatus';
import { prepareTrainingDataForRequest, refuseTooLong } from './prepareTrainingData';
import {
  canRetryTraining,
  prepareAndReplaceWaitingRun,
  queueNewVersionForRequest,
  queueTrainingForRequest,
  retryTrainingForRequest,
  waitingRunIsOutOfDate,
} from './queueTraining';
import { fetchCourseTrainingRuns, findActiveTrainingRun } from './trainingRunDb';

/** "2" from "v2". */
export function versionNumber(version: string): string {
  return version.replace(/^v/i, '');
}

/** What is known about a course's model and its training. Null is "not known". */
export interface TrainingFacts {
  registry: CourseModelRegistry | null;
  request: CourseModelRequest | null;
  /** Null for a professor, who cannot read them: the request says it instead. */
  runs: TrainingRun[] | null;
  questions: CourseSeedReviewRecord[] | null;
  /** The versions the server can answer with. Null when it did not say, or for a professor. */
  servable: string[] | null;
  now?: Date;
}

/** Where a course is on the way from approved questions to a model in class. */
export type TrainingStage =
  /** Nothing under way. */
  | 'idle'
  /** Somebody asked, and no run is queued yet. */
  | 'asked'
  /** Queued: somebody has to start it on the training computer. */
  | 'waiting'
  | 'training'
  /** Trained, but the server does not have it. */
  | 'install'
  /** Trained and on the server. */
  | 'give'
  | 'failed';

export interface TrainingView {
  stage: TrainingStage;
  inUse: CourseModelVersion | null;
  /** Trained, newer than the one in class, and not given to the class. */
  ready: CourseModelVersion | null;
  /** Newer than the one in class, and an administrator chose not to give it. */
  declined: CourseModelVersion | null;
  /** Every other trained version, newest first. */
  others: CourseModelVersion[];
  /** The number the next trained version will get. */
  nextNumber: number;
  run: TrainingRun | null;
  /** The run ended up unusable or silent, so it has to be started over. */
  startOver: 'outdated' | 'silent' | null;
  approved: number | null;
  /**
   * Approved questions that are new or changed since the last training took
   * its copy. Null when they could not be counted.
   */
  fresh: number | null;
  /** How many more approved questions training needs, or 0. */
  missing: number;
  tooLong: number;
}

function numberOf(version: CourseModelVersion): number {
  return Number(versionNumber(version.version)) || 0;
}

/** Approved questions decided or added after a moment. */
function approvedSince(questions: CourseSeedReviewRecord[], moment: string): number {
  const cutoff = Date.parse(moment);
  return questions.filter((question) => {
    const { reviewedAt, createdAt } = question as { reviewedAt?: unknown; createdAt?: unknown };
    const changed = Math.max(
      Date.parse(String(reviewedAt ?? '')) || 0,
      Date.parse(String(createdAt ?? '')) || 0,
    );
    return resolveExampleStatus(question) === 'approved' && changed > cutoff;
  }).length;
}

export function describeTraining({
  registry,
  request,
  runs: readRuns,
  questions,
  servable,
  now = new Date(),
}: TrainingFacts): TrainingView {
  const versions = registry ? sortVersionsNewestFirst(registry.versions) : [];
  const trained = versions.filter((version) => version.status === 'ready');
  const inUse = registry ? getServingVersion(registry) : null;
  const newest = [...trained].sort((a, b) => numberOf(b) - numberOf(a))[0] ?? null;
  const newer = newest && (!inUse || numberOf(newest) > numberOf(inUse)) ? newest : null;
  const declined = newer?.deployment === 'declined' ? newer : null;
  const ready = declined ? null : newer;

  const runs = readRuns ?? [];
  const active = findActiveTrainingRun(runs);
  const last = runs.at(-1) ?? null;
  const run = active ?? last;

  const approved = questions
    ? questions.filter((question) => resolveExampleStatus(question) === 'approved').length
    : null;

  // The copy a run took is from when it was queued, not from when it finished.
  const taken =
    active?.enqueuedAt ??
    runs.find((one) => one.runId === newest?.runId)?.enqueuedAt ??
    newest?.createdAt;
  const fresh = !questions ? null : taken ? approvedSince(questions, taken) : approved;

  let stage: TrainingStage = 'idle';
  if (active) {
    stage = active.state === 'queued' ? 'waiting' : 'training';
  } else if (ready) {
    stage = servable && !servable.includes(ready.version) ? 'install' : 'give';
  } else if (last?.state === 'failed' || request?.status === 'failed') {
    stage = 'failed';
  } else if (request?.status === 'requested') {
    stage = 'asked';
  } else if (request?.status === 'preparing' || request?.status === 'training') {
    // Read runs with none active mean the last start stopped halfway.
    stage = readRuns ? 'asked' : request.status === 'training' ? 'training' : 'waiting';
  }

  return {
    stage,
    inUse,
    ready,
    declined,
    others: versions.filter((one) => one !== inUse && one !== ready && one.status === 'ready'),
    nextNumber: Math.max(0, ...versions.map(numberOf)) + 1,
    run,
    startOver: !active
      ? null
      : waitingRunIsOutOfDate(active)
        ? 'outdated'
        : active.state !== 'queued' && canRetryTraining(request, runs, now)
          ? 'silent'
          : null,
    approved,
    fresh,
    missing: approved === null ? 0 : getModelReadiness(approved).remaining,
    tooLong: request?.preparation?.oversizedExamples ?? 0,
  };
}

/**
 * Train a course on every question approved now. One press does all of it: the
 * questions are gathered, checked and divided, and a run is queued for them.
 *
 * Whatever is already under way is read again first, because the page may be
 * old. A run that is still waiting is replaced, since it can only use the
 * questions it was queued with. A run that has gone silent is retired. A run
 * that is really training is left alone: the backend refuses, and its reason is
 * what the person reads.
 */
export async function trainCourse(courseId: string, approved: number): Promise<TrainingRun> {
  const runs = await fetchCourseTrainingRuns(courseId);
  let request = await fetchCourseModelRequest(courseId);
  if (!request) {
    request = await createCourseModelRequest(courseId, approved).catch(async (error: unknown) => {
      const theirs =
        error instanceof DuplicateModelRequestError ? await fetchCourseModelRequest(courseId) : null;
      if (!theirs) {
        throw error;
      }
      return theirs;
    });
  }

  const active = findActiveTrainingRun(runs);
  if (active) {
    return active.state === 'queued'
      ? (await prepareAndReplaceWaitingRun(courseId)).run
      : (await retryTrainingForRequest(courseId)).run;
  }
  if (request.status === 'ready' || request.status === 'failed') {
    return (await queueNewVersionForRequest(courseId, request)).run;
  }
  refuseTooLong(await prepareTrainingDataForRequest(courseId));
  return (await queueTrainingForRequest(courseId, await fetchCourseModelRequest(courseId))).run;
}

/* ------------------------------------------------------------------------ *
 * The typed commands, filled in
 * ------------------------------------------------------------------------ */

const CLUSTER = 'tillicum.hyak.uw.edu';
const CODE = 'https://github.com/D1Adamm/css360-syllabus-bot.git';

/** The UW NetID in a UW address. Null for any other address. */
export function netIdOf(email: string | null | undefined): string | null {
  return /^([a-z][a-z0-9]*)@uw\.edu$/i.exec(email?.trim() ?? '')?.[1]?.toLowerCase() ?? null;
}

/**
 * Everything the training computer needs, as one line for Terminal. It signs
 * in, gets the newest code, sends whatever an earlier training could not, and
 * starts the training that waits.
 */
export function startCommand(courseId: string, netId: string | null): string {
  const steps = [
    'cd /gpfs/projects/simswe/$USER/css360-syllabus-bot',
    `git pull --ff-only ${CODE} main`,
    `./training/run_training_queue.sh --once --course ${courseId}`,
  ];
  return `ssh -t ${netId ?? 'YOUR-NETID'}@${CLUSTER} '${steps.join(' && ')}'`;
}

/**
 * A version's name on the server. The whole course id, which no other course
 * can have, and the name the server itself uses when it installs one.
 */
export function modelTag(courseId: string, version: string): string {
  return `${courseId}-${version}`;
}

/** Run on the server, in this order, once the trained files are there. */
export function installCommands(courseId: string, version: string, baseModel = 'meta-llama/Llama-3.2-3B-Instruct'): string[] {
  const tag = modelTag(courseId, version);
  const base = `~/.cache/huggingface/hub/models--${baseModel.replaceAll('/', '--')}`;
  return [
    `backend/.venv/bin/python scripts/install_finetuned_adapter.py --course ${courseId} --version ${version} --tag ${tag} --adapter ~/model_artifacts/${courseId}/${version}/adapter --base-model-id ${baseModel} --base-model-path ${base}/snapshots/$(cat ${base}/refs/main)`,
    `./scripts/aiswe_finetuned.sh set-mapping ${courseId} ${version} ${tag}`,
  ];
}

/* ------------------------------------------------------------------------ *
 * Words
 * ------------------------------------------------------------------------ */

/** Why a run failed, as something to do about it. */
export function describeFailure(run: TrainingRun | null): string {
  switch (run?.completion?.failureStage) {
    case 'preflight':
      return 'The training computer was not ready, so nothing was trained. Training again should work.';
    case 'submission':
      return 'The training computer did not accept the job. Nothing is wrong with the questions. Train again.';
    case 'dataset':
      return 'The questions did not pass the check on the training computer. Train again to prepare them again.';
    case 'training':
      return 'Training started but did not finish. Look at the run details before you train again.';
    default:
      return 'The run details below say why.';
  }
}
