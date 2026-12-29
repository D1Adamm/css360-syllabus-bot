import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CourseSeedReviewRecord } from './api';
import type { CourseModelRegistry, CourseModelRequest, CourseModelVersion, TrainingRun } from '../types';

const mocks = vi.hoisted(() => ({
  runs: vi.fn(),
  request: vi.fn(),
  create: vi.fn(),
  prepare: vi.fn(),
  queue: vi.fn(),
  queueNew: vi.fn(),
  replace: vi.fn(),
  retry: vi.fn(),
}));

vi.mock('./trainingRunDb', async (original) => ({ ...(await original<object>()), fetchCourseTrainingRuns: mocks.runs }));
vi.mock('./courseModelRequestDb', async (original) => ({
  ...(await original<object>()),
  fetchCourseModelRequest: mocks.request,
  createCourseModelRequest: mocks.create,
}));
vi.mock('./prepareTrainingData', async (original) => ({
  ...(await original<object>()),
  prepareTrainingDataForRequest: mocks.prepare,
}));
vi.mock('./queueTraining', async (original) => ({
  ...(await original<object>()),
  queueTrainingForRequest: mocks.queue,
  queueNewVersionForRequest: mocks.queueNew,
  prepareAndReplaceWaitingRun: mocks.replace,
  retryTrainingForRequest: mocks.retry,
}));

import { DuplicateModelRequestError } from './courseModelRequestDb';
import {
  describeTraining,
  installCommands,
  modelTag,
  netIdOf,
  startCommand,
  trainCourse,
  type TrainingFacts,
} from './courseTraining';

const COURSE = 'css360d-fall-2026-q0ne';
const NOW = new Date('2026-12-20T12:00:00Z');

function version(name: string, over: Partial<CourseModelVersion> = {}): CourseModelVersion {
  return {
    version: name,
    baseModel: 'base',
    trainingExampleCount: 50,
    status: 'ready',
    deployment: 'offline',
    artifactRef: `${COURSE}/${name}/adapter`,
    createdAt: '2026-12-02T10:00:00Z',
    ...over,
  };
}

function registry(...versions: CourseModelVersion[]): CourseModelRegistry {
  return {
    currentVersion: versions.at(-1)!.version,
    versions: Object.fromEntries(versions.map((one) => [one.version, one])),
  };
}

function run(over: Partial<TrainingRun> = {}): TrainingRun {
  return {
    runId: 'run-1',
    courseId: COURSE,
    mode: 'full',
    state: 'queued',
    enqueuedAt: '2026-12-20T10:00:00Z',
    updatedAt: '2026-12-20T10:00:00Z',
    datasetRef: `exports/${COURSE}`,
    approvedExampleCount: 40,
    trainExamples: 60,
    validationExamples: 6,
    attempt: 0,
    ...over,
  };
}

function request(status: CourseModelRequest['status'], over: Partial<CourseModelRequest> = {}): CourseModelRequest {
  return {
    courseId: COURSE,
    status,
    requestedAt: '2026-12-20T09:00:00Z',
    updatedAt: '2026-12-20T09:00:00Z',
    approvedExampleCount: 40,
    ...over,
  };
}

function approved(count: number, reviewedAt: string): CourseSeedReviewRecord[] {
  return Array.from({ length: count }, (_, index) => ({ id: `${reviewedAt}-${index}`, reviewStatus: 'approved', reviewedAt })) as CourseSeedReviewRecord[];
}

const see = (facts: Partial<TrainingFacts>) =>
  describeTraining({ registry: null, request: null, runs: [], questions: [], servable: [], now: NOW, ...facts });

const LIVE = version('v2', { deployment: 'online', runId: 'run-0' });

describe('describeTraining: where a course is', () => {
  it('has nothing under way at first, and counts what is missing', () => {
    expect(see({ questions: approved(12, '2026-12-01T00:00:00Z') })).toMatchObject({
      stage: 'idle', inUse: null, ready: null, nextNumber: 1, approved: 12, missing: 18,
    });
  });

  it('follows a run from waiting to training', () => {
    expect(see({ runs: [run()] }).stage).toBe('waiting');
    expect(see({ runs: [run({ state: 'submitted' })] }).stage).toBe('training');
    expect(see({ runs: [run({ state: 'training' })] }).stage).toBe('training');
  });

  it('asks for the install only when the server says it lacks the version', () => {
    const models = registry(LIVE, version('v3'));
    expect(see({ registry: models, servable: ['v2'] }).stage).toBe('install');
    expect(see({ registry: models, servable: ['v2', 'v3'] }).stage).toBe('give');
    expect(see({ registry: models, servable: null }).stage).toBe('give');
  });

  it('is done once the newest version is in class, and lists the rest', () => {
    const view = see({ registry: registry(version('v9'), version('v10', { deployment: 'online' })) });
    expect(view).toMatchObject({ stage: 'idle', ready: null, nextNumber: 11 });
    expect(view.inUse?.version).toBe('v10');
    expect(view.others.map((one) => one.version)).toEqual(['v9']);
  });

  it('reads a request with no run as asked, never as waiting for a run that is not there', () => {
    expect(see({ request: request('requested') }).stage).toBe('asked');
    expect(see({ request: request('preparing') }).stage).toBe('asked');
  });

  it('goes by the request alone for a professor', () => {
    expect(see({ runs: null, request: request('preparing') }).stage).toBe('waiting');
    expect(see({ runs: null, request: request('training') }).stage).toBe('training');
    expect(see({ runs: null, request: request('failed') }).stage).toBe('failed');
  });

  it('says when a run has to be started over', () => {
    const asked = request('training', { currentRunId: 'run-1' });
    expect(see({ request: asked, runs: [run({ datasetChanged: true })] }).startOver).toBe('outdated');
    expect(see({ request: asked, runs: [run({ state: 'training', updatedAt: '2026-12-20T11:30:00Z' })] }).startOver).toBeNull();
    expect(see({ request: asked, runs: [run({ state: 'training', updatedAt: '2026-12-19T11:30:00Z' })] }).startOver).toBe('silent');
  });
});

describe('describeTraining: what is new', () => {
  const old = approved(40, '2026-12-01T09:00:00Z');

  it('counts from when the run took its copy, not from when it finished', () => {
    const facts = {
      registry: registry(LIVE),
      runs: [run({ runId: 'run-0', state: 'succeeded', enqueuedAt: '2026-12-02T08:00:00Z' })],
      questions: [...old, ...approved(3, '2026-12-02T09:00:00Z')],
    };
    expect(see(facts).fresh).toBe(3);
    // A professor cannot read the run, so the version's date has to do.
    expect(see({ ...facts, runs: null }).fresh).toBe(0);
  });

  it('counts every approved question before the first training, and nothing it could not read', () => {
    expect(see({ questions: old }).fresh).toBe(40);
    expect(see({ questions: null })).toMatchObject({ fresh: null, approved: null, missing: 0 });
  });
});

describe('trainCourse', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.runs.mockResolvedValue([]);
    mocks.prepare.mockResolvedValue({ preparation: {}, tooLong: [] });
    for (const queued of [mocks.queue, mocks.queueNew, mocks.replace, mocks.retry]) {
      queued.mockResolvedValue({ run: run() });
    }
  });

  it('asks, prepares and queues in one go for a course that never trained', async () => {
    mocks.request.mockResolvedValueOnce(null).mockResolvedValueOnce(request('preparing'));
    mocks.create.mockResolvedValue(request('requested'));
    await trainCourse(COURSE, 40);
    expect(mocks.create).toHaveBeenCalledWith(COURSE, 40);
    expect(mocks.prepare).toHaveBeenCalledWith(COURSE);
    expect(mocks.queue).toHaveBeenCalledWith(COURSE, expect.objectContaining({ status: 'preparing' }));
  });

  it("picks up the professor's request when both press at once", async () => {
    mocks.request.mockResolvedValueOnce(null).mockResolvedValue(request('requested'));
    mocks.create.mockRejectedValue(new DuplicateModelRequestError());
    await trainCourse(COURSE, 40);
    expect(mocks.queue).toHaveBeenCalled();
  });

  it.each(['ready', 'failed'] as const)('queues a new version after a %s request', async (status) => {
    mocks.request.mockResolvedValue(request(status));
    await trainCourse(COURSE, 40);
    expect(mocks.queueNew).toHaveBeenCalledOnce();
    expect(mocks.prepare).not.toHaveBeenCalled();
  });

  it('replaces a run that is still waiting', async () => {
    mocks.request.mockResolvedValue(request('preparing'));
    mocks.runs.mockResolvedValue([run()]);
    await trainCourse(COURSE, 40);
    expect(mocks.replace).toHaveBeenCalledWith(COURSE);
    expect(mocks.retry).not.toHaveBeenCalled();
  });

  it('leaves it to the backend whether a started run may be retired', async () => {
    mocks.request.mockResolvedValue(request('training'));
    mocks.runs.mockResolvedValue([run({ state: 'training' })]);
    mocks.retry.mockRejectedValue(new Error('still running'));
    await expect(trainCourse(COURSE, 40)).rejects.toThrow('still running');
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it('queues nothing when a question is too long', async () => {
    mocks.request.mockResolvedValue(request('requested'));
    mocks.prepare.mockResolvedValue({ preparation: {}, tooLong: ['s1', 's2'] });
    await expect(trainCourse(COURSE, 40)).rejects.toMatchObject({ count: 2, questionIds: ['s1', 's2'] });
    expect(mocks.queue).not.toHaveBeenCalled();
  });
});

describe('the typed commands', () => {
  it('uses the name the server gives a version', () => {
    // The same as model_tag in backend/app/model_delivery.py.
    expect(modelTag(COURSE, 'v1')).toBe('css360d-fall-2026-q0ne-v1');
  });

  it('fills in the course everywhere', () => {
    for (const command of [startCommand(COURSE, null), ...installCommands(COURSE, 'v3')]) {
      expect(command).toContain(COURSE);
    }
    expect(installCommands(COURSE, 'v3', 'lab/Other-7B')[0]).toContain('models--lab--Other-7B/snapshots/');
  });

  it('signs in with the NetID of a UW address, and asks for it otherwise', () => {
    expect(netIdOf('Prof1@uw.edu')).toBe('prof1');
    for (const other of ['prof@gmail.com', "x';rm@uw.edu", 'a.b@uw.edu', undefined]) {
      expect(netIdOf(other)).toBeNull();
    }
    expect(startCommand(COURSE, 'prof1')).toMatch(/^ssh -t prof1@tillicum\.hyak\.uw\.edu '[^']+'$/);
    expect(startCommand(COURSE, null)).toContain('YOUR-NETID@');
  });
});
