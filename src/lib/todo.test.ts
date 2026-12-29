import { describe, expect, it } from 'vitest';
import type { CourseSeedReviewRecord } from './api';
import { courseTodos, todoHeading, type CourseFacts } from './todo';

const seeds = (count: number, reviewStatus: string) =>
  Array.from({ length: count }, (_, id) => ({ id: `${reviewStatus}${id}`, reviewStatus, createdAt: '2026-12-01T00:00:00Z' })) as unknown as CourseSeedReviewRecord[];

const version = (name: string, deployment: string) => ({
  version: name, baseModel: 'b', trainingExampleCount: 30, status: 'ready', deployment, artifactRef: 'a', createdAt: '2026-12-10T00:00:00Z',
});
const models = (...all: ReturnType<typeof version>[]) =>
  ({ currentVersion: all[0]!.version, versions: Object.fromEntries(all.map((one) => [one.version, one])) }) as never;

function todos(over: Partial<Omit<CourseFacts, 'training' | 'metadata'>> & { training?: object; metadata?: object } = {}) {
  return courseTodos({
    courseId: 'demo',
    questions: seeds(30, 'approved'),
    indexed: 12,
    ...over,
    metadata: { name: 'DEMO 1', syllabusStatus: 'indexed', ...over.metadata } as never,
    training: { registry: models(version('v1', 'online')), request: null, runs: [], servable: ['v1'], ...over.training },
  });
}
const text = (list: ReturnType<typeof todos>) => list.map((item) => item.text);

describe('courseTodos', () => {
  it('lists nothing for a course that needs nothing', () => {
    expect(todos()).toEqual([]);
  });

  it('counts questions waiting, edited ones too, and links to them', () => {
    const list = todos({ questions: [...seeds(30, 'approved'), ...seeds(4, 'generated'), ...seeds(1, 'edited')] });
    expect(list).toMatchObject([{ mark: 5, text: 'questions are waiting for approval', to: '/professor/course/demo/examples' }]);
  });

  it('offers training only once there is enough to train on', () => {
    expect(todos({ training: { registry: null } })).toMatchObject([{ mark: 30, action: 'Train this course', to: '/professor/course/demo/model' }]);
    expect(todos({ training: { registry: null }, questions: seeds(29, 'approved') })).toEqual([]);
  });

  it('tells a version to install from one to give to the class', () => {
    const registry = models(version('v1', 'online'), version('v2', 'offline'));
    expect(text(todos({ training: { registry } }))).toEqual(['Version 2 of the course model is trained and on its way to the class server']);
    expect(todos({ training: { registry, servable: ['v1', 'v2'] } })).toMatchObject([{ action: 'Give to class' }]);
  });

  it('is quiet while training runs, and speaks up when it goes silent', () => {
    const run = (updatedAt: string) => ({ runId: 'r', courseId: 'demo', state: 'training', enqueuedAt: updatedAt, updatedAt, datasetRef: 'x' });
    const request = { status: 'training', currentRunId: 'r' };
    expect(todos({ training: { request, runs: [run(new Date().toISOString())] } })).toEqual([]);
    expect(text(todos({ training: { request, runs: [run('2026-12-01T00:00:00Z')] } }))).toEqual(['Nothing has been heard from the training for hours']);
  });

  it('marks what the class is missing as a fault', () => {
    expect(todos({ training: { servable: [] } })).toMatchObject([{ fault: true, order: 0 }]);
    expect(todos({ indexed: null })).toMatchObject([{ fault: true, action: 'Upload it again' }]);
    expect(todos({ metadata: { syllabusStatus: 'index_failed' } })).toMatchObject([{ fault: true }]);
    // Not known is not a fault: the page says once that the server is down.
    expect(todos({ training: { servable: null } })).toEqual([]);
  });

  it('asks for a syllabus once, not twice', () => {
    expect(text(todos({ metadata: { syllabusStatus: 'not_uploaded' }, indexed: null }))).toEqual(['There is no syllabus yet']);
  });
});

it('says how many in words', () => {
  expect([0, 1, 4, 23].map(todoHeading)).toEqual(['Nothing needs you right now', 'One thing needs you', 'Four things need you', '23 things need you']);
});
