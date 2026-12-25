import { describe, expect, it } from 'vitest';
import type { EvaluationRecord, EvaluationResponseSnapshot, ModelKey } from '../types';
import { isEvaluationRecord } from '../utils/evaluationUtils';
import {
  byQuestion,
  byVersion,
  questionOf,
  ratingsAsSpreadsheet,
  resultsHeadline,
  tally,
  tallyReports,
} from './results';

/*
 * Three shapes of rating are in the database and all of them count: from before
 * live questions, from before the form was cut down, and from now, with the four
 * answers and the model version.
 */
const oldest: EvaluationRecord = {
  id: 'oldest', comparisonId: 'comparison-001', mostAccurate: 'rag', mostHelpful: 'rag', mostConcise: 'base',
  bestGrounded: 'rag', preferredModel: 'rag', hallucinationFlags: [], comment: 'Older note', createdAt: '2026-01-01T00:00:00Z',
};
const live: EvaluationRecord = {
  ...oldest, id: 'live', comparisonId: 'question-run-7', mostAccurate: 'fineTunedRag', bestGrounded: 'fineTunedRag',
  preferredModel: 'fineTunedRag', hallucinationFlags: ['base'], questionText: 'Can I email about my grade?', runId: 'run-7',
};

const answer = (text: string, version: string | null = null, error: string | null = null): EvaluationResponseSnapshot => ({
  text, error, sources: ['Part 3'], model: 'llama', modelVersion: version, engine: 'local',
});
function rating(id: string, over: Partial<EvaluationRecord> & { version?: string | null; text?: string } = {}): EvaluationRecord {
  const { version = 'v2', text = 'Tuesday', ...rest } = over;
  return {
    id, comparisonId: `question-${id}`, runId: id, questionText: 'When is the midterm?', mostAccurate: 'fineTuned',
    preferredModel: 'fineTunedRag', hallucinationFlags: ['base', 'rag'], createdAt: '2026-12-01T00:00:00Z',
    responses: { base: answer(text), rag: answer(text), fineTuned: answer(text, version), fineTunedRag: answer(text, version) },
    ...rest,
  };
}
const now = rating('now');

describe('reading ratings', () => {
  it('accepts all three shapes, and the nulls the backend sends', () => {
    const nulls = { ...now, mostHelpful: null, mostConcise: null, bestGrounded: null, comment: null, questionText: null, runId: null };
    for (const one of [oldest, live, now, nulls]) {
      expect(isEvaluationRecord(one)).toBe(true);
    }
  });

  it('refuses a rating that names something else than the four approaches', () => {
    const { mostAccurate: _accurate, ...unfinished } = now;
    expect(isEvaluationRecord({ ...now, bestGrounded: 'gpt4' })).toBe(false);
    expect(isEvaluationRecord(unfinished)).toBe(false);
  });
});

describe('counting', () => {
  it('counts a question only among the ratings that were asked it', () => {
    expect(tally([oldest, live, now], 'bestGrounded')).toEqual({ counts: { base: 0, rag: 1, fineTuned: 0, fineTunedRag: 1 }, of: 2 });
    expect(tally([oldest, live, now], 'preferredModel').of).toBe(3);
    expect(tally([now], 'mostHelpful').of).toBe(0);
  });

  it('counts reports out of all ratings', () => {
    expect(tallyReports([oldest, live, now])).toEqual({ counts: { base: 2, rag: 1, fineTuned: 0, fineTunedRag: 0 }, of: 3 });
  });

  it('says who is ahead only when somebody is', () => {
    const prefer = (...keys: ModelKey[]) => keys.map((preferredModel, index) => ({ ...now, id: String(index), preferredModel }));
    expect(resultsHeadline(prefer('rag', 'rag', 'base'))).toBe('Students preferred RAG');
    expect(resultsHeadline(prefer('rag', 'base'))).toBe('Students are split between Base and RAG');
    expect(resultsHeadline(prefer('rag', 'base', 'fineTuned'))).toBe('Students have no favorite yet');
    expect(resultsHeadline(prefer('rag'))).toBe('The first student preferred RAG');
  });
});

describe('byVersion', () => {
  it('never adds the ratings of different versions together', () => {
    const groups = byVersion([oldest, rating('a', { version: 'v2' }), rating('b', { version: 'v10' }), rating('c', { version: 'v2' })]);
    expect(groups.map(({ label, ratings }) => [label, ratings.length])).toEqual([
      ['Version 10', 1],
      ['Version 2', 2],
      ['No version saved', 1],
    ]);
  });

  it('knows the version when only one of the two trained answers came through', () => {
    const one = rating('a', { responses: { fineTuned: answer('x', 'v3'), fineTunedRag: answer('', null, 'Too slow') } });
    expect(byVersion([one])[0]!.version).toBe('v3');
  });
});

describe('byQuestion', () => {
  it('puts the same question from different students together, most rated first', () => {
    const results = byQuestion([oldest, rating('a'), rating('b', { questionText: ' when is the MIDTERM ' })]);
    expect(results.map(({ question, ratings }) => [question, ratings.length])).toEqual([
      ['When is the midterm?', 2],
      [questionOf(oldest), 1],
    ]);
  });

  it('finds the words of the oldest questions, and falls back to the id', () => {
    expect(questionOf(oldest)).not.toBe('comparison-001');
    expect(questionOf({ ...oldest, comparisonId: 'gone' })).toBe('gone');
  });

  it('keeps answers in other words apart, and has none for a rating without them', () => {
    const [result] = byQuestion([rating('a'), rating('b', { text: 'On Tuesday' }), rating('c')]);
    expect(result!.sets.map((set) => set.ratings.length)).toEqual([2, 1]);
    expect(byQuestion([oldest])[0]!.sets).toEqual([]);
  });

  it('shows why an answer is missing', () => {
    const [result] = byQuestion([rating('a', { responses: { base: answer('', null, 'Took too long.'), rag: answer('Hi') } })]);
    const answers = result!.sets[0]!.answers!;
    expect(answers.base).toEqual({ status: 'error', message: 'Took too long.' });
    expect(answers.fineTuned).toMatchObject({ status: 'error' });
    expect(answers.rag).toMatchObject({ status: 'success', text: 'Hi', sources: ['Part 3'] });
  });
});

describe('ratingsAsSpreadsheet', () => {
  const table = (...ratings: EvaluationRecord[]) => {
    const [head, ...rows] = ratingsAsSpreadsheet(ratings).slice(1).trim().split('\r\n');
    return { head: head!.split(','), rows };
  };

  it('has every rating and everything saved with it', () => {
    const { head, rows } = table(oldest, live, { ...now, participantId: 'p1', courseId: 'demo' });
    expect(rows).toHaveLength(3);
    const last = Object.fromEntries(head.map((title, index) => [title, rows[2]!.split(',')[index]]));
    expect(last).toMatchObject({
      Question: 'When is the midterm?',
      'Prefer overall': 'Fine-Tuned + RAG',
      'Says something not in the syllabus': 'Base; RAG',
      'Course model version': 'v2',
      'Fine-Tuned: answer': 'Tuesday',
      'Fine-Tuned: model': 'llama',
      'Fine-Tuned: model version': 'v2',
      'Fine-Tuned: engine': 'local',
      'RAG: syllabus parts used': 'Part 3',
      'Closest to the syllabus (no longer asked)': '',
      'Student number': 'p1',
      'Rating id': 'now',
    });
  });

  it('keeps commas, quotes and lines inside their cell', () => {
    expect(ratingsAsSpreadsheet([{ ...oldest, comment: 'Good, "very"\nclear' }])).toContain('"Good, ""very""\nclear"');
  });

  it('never lets typed text run as a formula', () => {
    const text = ratingsAsSpreadsheet([{ ...oldest, comment: '=HYPERLINK("http://x")', questionText: '+1 or not?' }]);
    expect(text).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(text).toContain("'+1 or not?");
  });

  it('starts with the mark that makes Excel read accents', () => {
    expect(ratingsAsSpreadsheet([]).charCodeAt(0)).toBe(0xfeff);
  });
});
