import {
  exportApprovedCourseSeeds,
  listCourseSeeds,
  prepareTrainingSplit,
  splitSummaryDetails,
} from './api';
import { assertValidCourseId } from './courseId';
import { updateCourseModelRequest } from './courseModelRequestDb';
import { countExamples } from './exampleCounts';
import { RECOMMENDED_APPROVED_EXAMPLES } from './modelStatus';
import type { CourseModelRequestPreparation } from '../types';

/**
 * Turns a `requested` model request into a prepared training dataset.
 *
 * Deliberately no new backend code. Steps 3 and 4 — exporting approved examples
 * in the QLoRA fine-tune format and producing the deterministic train/validation
 * split — are exactly what `POST .../seeds/export-approved` and
 * `POST .../seeds/prepare-training-split` already do, writing into the
 * course-scoped `data/exports/{courseId}/`. Reimplementing either would give us
 * a second split that could disagree with the one training actually consumes.
 *
 * What this adds is the part that did not exist: re-checking the approved count
 * at preparation time, refusing when it is short, and recording the outcome on
 * the request.
 *
 * It stops at prepared data. No job is submitted, nothing is trained, no
 * adapter is promoted, and the model registry is not touched.
 *
 * Course isolation: `courseId` is validated once and then passed to every call.
 * Each endpoint scopes its own reads and writes by that id, so preparing one
 * course can never read or export another's examples.
 */

export class InsufficientApprovedExamplesError extends Error {
  readonly approved: number;
  readonly required: number;

  constructor(approved: number, required: number) {
    super(
      `This course has ${approved} approved question${approved === 1 ? '' : 's'}. ` +
        `Training needs ${required}.`,
    );
    this.name = 'InsufficientApprovedExamplesError';
    this.approved = approved;
    this.required = required;
  }
}

/**
 * Course-scoped, machine-independent dataset reference.
 *
 * The backend returns absolute paths; storing one would embed a machine layout
 * in a record the professor UI also reads.
 */
export function datasetRefForCourse(courseId: string): string {
  return `exports/${courseId}`;
}

export interface PrepareTrainingDataResult {
  preparation: CourseModelRequestPreparation;
  /** Questions training would refuse as too long, by id. */
  tooLong: string[];
}

/** Some questions do not fit in training, which then refuses all of them. */
export class TooLongToTrainError extends Error {
  readonly questionIds: string[];
  readonly count: number;

  constructor(count: number, questionIds: string[]) {
    super(`${count} question${count === 1 ? ' is' : 's are'} too long to train on.`);
    this.name = 'TooLongToTrainError';
    this.count = count;
    this.questionIds = questionIds;
  }
}

/** Call before queueing: a run on data training refuses is a wasted sign-in. */
export function refuseTooLong({ preparation, tooLong }: PrepareTrainingDataResult): void {
  const count = tooLong.length || (preparation.oversizedExamples ?? 0);
  if (count > 0) {
    throw new TooLongToTrainError(count, tooLong);
  }
}

export interface PrepareTrainingDataOptions {
  /** Override for tests. Defaults to the shared recommendation. */
  minimumApproved?: number;
}

/**
 * Export every approved example, split it, and describe the result.
 *
 * Writes the course's prepared files and nothing else; each caller records the
 * result on the request in the way its own situation needs.
 */
async function buildTrainingData(
  courseId: string,
  minimumApproved: number,
): Promise<PrepareTrainingDataResult> {
  // 1. Re-count now. The professor's original figure was recorded when they
  //    asked and may be stale — examples can be rejected after a request.
  const seeds = await listCourseSeeds(courseId);
  const counts = countExamples(seeds.seeds ?? []);

  if (counts.approved < minimumApproved) {
    throw new InsufficientApprovedExamplesError(counts.approved, minimumApproved);
  }

  // 2. Export approved-only examples for this course, in the format the
  //    fine-tune workflow already consumes.
  await exportApprovedCourseSeeds(courseId);

  // 3. Deterministic train/validation split over that export.
  const split = await prepareTrainingSplit(courseId);

  // The digest pins what was prepared; a queued run records the same value
  // and the worker refuses files that no longer match it. The oversized
  // count is what training would refuse — surfaced here so it is fixed
  // before a run is queued, not discovered on the cluster.
  const details = splitSummaryDetails(split.summary);
  const preparation: CourseModelRequestPreparation = {
    preparedAt: new Date().toISOString(),
    sourceApprovedExampleCount: counts.approved,
    datasetRef: datasetRefForCourse(courseId),
    trainExamples: Number(split.summary?.trainExamples) || 0,
    validationExamples: Number(split.summary?.validationExamples) || 0,
    ...(Number.isFinite(Number(split.summary?.splitSeed))
      ? { splitSeed: Number(split.summary?.splitSeed) }
      : {}),
    ...(details.datasetSha256 ? { datasetSha256: details.datasetSha256 } : {}),
    ...(details.oversizedExamples > 0 ? { oversizedExamples: details.oversizedExamples } : {}),
  };
  return { preparation, tooLong: details.oversizedIds };
}

/**
 * Prepare a course's training data again without moving its request.
 *
 * For a course that already has a model, or a run waiting: only `preparation`
 * is written. The status still says what is true of the course, and a failure
 * leaves the request exactly as it was.
 */
export async function refreshTrainingData(
  courseId: string,
  { minimumApproved = RECOMMENDED_APPROVED_EXAMPLES }: PrepareTrainingDataOptions = {},
): Promise<PrepareTrainingDataResult> {
  assertValidCourseId(courseId);
  const built = await buildTrainingData(courseId, minimumApproved);
  await updateCourseModelRequest(courseId, { preparation: built.preparation });
  return built;
}

export async function prepareTrainingDataForRequest(
  courseId: string,
  { minimumApproved = RECOMMENDED_APPROVED_EXAMPLES }: PrepareTrainingDataOptions = {},
): Promise<PrepareTrainingDataResult> {
  assertValidCourseId(courseId);

  try {
    const built = await buildTrainingData(courseId, minimumApproved);

    /*
     * Move to `preparing` and record what was produced.
     *
     * `preparing` — not `training`. Nothing is training: a dataset exists and a
     * job has not been submitted. Saying `training` here would be a lie that a
     * professor reads directly.
     */
    await updateCourseModelRequest(courseId, {
      status: 'preparing',
      preparation: built.preparation,
      // Clear any error from a previous attempt.
      preparationError: '',
    });

    return built;
  } catch (error) {
    /*
     * Leave the request retryable rather than terminal.
     *
     * `failed` means the model could not be produced, and it is terminal — it
     * would unlock a fresh professor request over a hiccup in data preparation.
     * Returning it to `requested` with the reason recorded keeps the queue
     * honest and lets an administrator simply try again.
     */
    const message =
      error instanceof Error ? error.message : 'Preparation failed for an unknown reason.';

    try {
      await updateCourseModelRequest(courseId, {
        status: 'requested',
        preparationError: message,
      });
    } catch {
      // Reporting the original failure matters more than recording it.
    }

    throw error;
  }
}
