import { describe, expect, it } from 'vitest';
import { eightyOfOneTwenty, preparation } from '../test/preparationFixtures';
import { classChecks } from './classChecks';

type Facts = Parameters<typeof classChecks>[0];
const READY = preparation({
  counts: { ...preparation().counts, readyAnswers: 8, fullyPreparedQuestions: 2, preparableAnswers: 0 },
});
const check = (over: Partial<Facts> = {}) =>
  Object.fromEntries(
    classChecks({
      courseId: 'demo',
      syllabus: 'indexed',
      code: 'ABC123',
      preparation: READY,
      model: { courseId: 'demo', version: 'v2', answering: true },
      ...over,
    }).map((one) => [one.id, one]),
  );

describe('classChecks', () => {
  it('ticks everything for a course that is ready', () => {
    const all = check();
    expect(Object.values(all).map((one) => one.state)).toEqual(['done', 'done', 'done', 'done']);
    expect(all.code!.text).toContain('ABC123');
    expect(all.answers!.text).toBe('The answers to 2 questions are cached');
    expect(all.model!.text).toContain('Version 2');
  });

  it('never takes "could not be read" for "missing"', () => {
    const all = check({ syllabus: null, code: null, preparation: null, model: null });
    expect(new Set(Object.values(all).map((one) => one.state))).toEqual(new Set(['unknown']));
  });

  it('tells what somebody has to do from what gets done by itself', () => {
    expect(check({ syllabus: 'processing' }).syllabus!.state).toBe('wait');
    expect(check({ syllabus: 'index_failed' }).syllabus).toMatchObject({ state: 'todo', action: 'Upload syllabus' });
    expect(check({ code: '' }).code!.state).toBe('todo');
    expect(check({ preparation: eightyOfOneTwenty() }).answers).toMatchObject({ state: 'todo', text: 'The answers to 20 of 30 chosen questions are cached' });
    expect(check({ preparation: eightyOfOneTwenty({ running: true }) }).answers).toMatchObject({ state: 'wait' });
    expect(check({ preparation: preparation({ enabled: false }) }).answers!.state).toBe('wait');
  });

  it('says when students would get no Fine-Tuned answers', () => {
    expect(check({ model: { courseId: 'demo', version: null, answering: null } }).model!.text).toBe('There is no course model yet');
    expect(check({ model: { courseId: 'demo', version: 'v2', answering: false } }).model).toMatchObject({ state: 'todo', action: 'Open Model' });
  });
});
