import { describe, expect, it } from 'vitest';
import type { CourseSeedReviewRecord } from './api';
import { eightyOfOneTwenty, preparation } from '../test/preparationFixtures';
import { courseNextStep, modelLine, questionsLine, syllabusLine, type CourseHomeFacts } from './courseHome';

const seeds = (count: number, reviewStatus: string) =>
  Array.from({ length: count }, (_, id) => ({ id: `${reviewStatus}${id}`, reviewStatus, createdAt: '2026-12-01T00:00:00Z' })) as unknown as CourseSeedReviewRecord[];
const version = (name: string, deployment: string) => ({
  version: name, baseModel: 'b', trainingExampleCount: 30, status: 'ready', deployment, artifactRef: 'a', createdAt: '2026-12-10T00:00:00Z',
});
const models = (...all: ReturnType<typeof version>[]) =>
  ({ currentVersion: all[0]!.version, versions: Object.fromEntries(all.map((one) => [one.version, one])) }) as never;
const metadata = (over: object = {}) =>
  ({ name: 'DEMO 1', syllabusStatus: 'indexed', syllabusFileName: 's.pdf', chunkCount: 9, ...over }) as never;
const training = (over: object = {}) =>
  ({ registry: models(version('v1', 'online')), request: null, runs: [], servable: ['v1'], ...over }) as never;

const next = (over: Partial<CourseHomeFacts> = {}) =>
  courseNextStep({
    courseId: 'demo',
    course: 'DEMO 1',
    admin: false,
    metadata: metadata(),
    questions: seeds(30, 'approved'),
    training: training(),
    hasCode: true,
    preparation: eightyOfOneTwenty(),
    ...over,
  });

describe('courseNextStep', () => {
  it('says the course is ready when nothing is left', () => {
    expect(next()).toEqual({ heading: 'DEMO 1 is ready for class' });
  });

  it('puts what is broken first, then questions, then training', () => {
    const questions = [...seeds(30, 'approved'), ...seeds(3, 'generated')];
    expect(next({ metadata: metadata({ syllabusStatus: 'index_failed' }), questions }).heading).not.toMatch(/3 questions/);
    expect(next({ questions })).toMatchObject({ heading: '3 questions are waiting for approval', to: '/professor/course/demo/examples' });
  });

  it('a professor asks for training, an administrator starts it', () => {
    const without = { training: training({ registry: null }) };
    expect(next(without).action).toBe('Ask for training');
    expect(next({ ...without, admin: true }).action).toBe('Train this course');
  });

  it('does not send a professor after a training only an administrator can move', () => {
    const trained = { training: training({ registry: models(version('v1', 'online'), version('v2', 'offline')) }) };
    expect(next(trained).heading).toBe('DEMO 1 is ready for class');
    expect(next({ ...trained, admin: true }).to).toBe('/professor/course/demo/model');
  });

  it('names the class code and prepared answers, but only when it knows they are missing', () => {
    expect(next({ hasCode: false }).action).toBe('Create a class code');
    expect(next({ hasCode: null }).heading).toBe('DEMO 1 is ready for class');
    expect(next({ preparation: preparation() }).action).toBe('Prepare answers');
    expect(next({ preparation: null }).heading).toBe('DEMO 1 is ready for class');
    expect(next({ preparation: preparation({ enabled: false }) }).heading).toBe('DEMO 1 is ready for class');
  });

  it('says the first questions are being written instead of asking for them', () => {
    const generating = metadata({ starterSeedGeneration: { status: 'generating' } });
    const step = next({ metadata: generating, questions: [], training: training({ registry: null }) });
    expect(step.heading).toMatch(/being written/);
    expect(step.to).toBeUndefined();
    expect(questionsLine({ metadata: generating, questions: [] })).toBe('0 approved, more are being written');
  });
});

describe('the lines on Home', () => {
  it('counts edited questions as waiting', () => {
    const questions = [...seeds(5, 'approved'), ...seeds(2, 'generated'), ...seeds(1, 'edited')];
    expect(questionsLine({ metadata: metadata(), questions })).toBe('5 approved, 3 waiting');
    expect(questionsLine({ metadata: metadata(), questions: [] })).toBe('No questions yet');
  });

  it('describes the version the class has, not the newest one', () => {
    expect(modelLine(training({ registry: models(version('v1', 'online'), version('v2', 'offline')) }))).toBe(
      'The class is using version 1, a new one is trained',
    );
    expect(modelLine(training({ registry: models(version('v1', 'offline')) }))).toBe('Version 1 is trained, but not in class yet');
    expect(modelLine(training({ registry: null }))).toBe('No model yet');
  });

  it('tells a missing syllabus from a failed one', () => {
    expect(syllabusLine('indexed', 's.pdf')).toBe('The answers come from s.pdf');
    expect(syllabusLine('not_uploaded', null)).toBe('There is no syllabus yet');
    expect(syllabusLine('index_failed', 's.pdf')).toBe('The syllabus could not be read');
  });
});
