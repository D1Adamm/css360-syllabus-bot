import { describe, expect, it } from 'vitest';
import type { CourseSeedReviewRecord } from './api';
import { matchesSearch, numbersIn, questionsAsText, toCourseQuestions } from './questionList';

const record = (id: string, extra: Partial<CourseSeedReviewRecord> = {}) =>
  ({
    id,
    question: `Question ${id}?`,
    answer: `Answer ${id}.`,
    category: 'Grading',
    sourceSection: 'Late work',
    reviewStatus: 'generated',
    origin: 'ai_generated',
    ...extra,
  }) as CourseSeedReviewRecord;

describe('toCourseQuestions', () => {
  it('numbers from the oldest, so a new question changes no other number', () => {
    const before = toCourseQuestions([record('b'), record('a')]);
    expect(before.map((item) => [item.id, item.number])).toEqual([
      ['a', 1],
      ['b', 2],
    ]);
    const after = toCourseQuestions([record('c'), record('b'), record('a')]);
    expect(after.slice(0, 2)).toEqual(before);
    expect(after[2]).toMatchObject({ id: 'c', number: 3 });
  });

  it('puts an edited question under To review, with what it said before', () => {
    const [item] = toCourseQuestions([
      record('a', { reviewStatus: 'edited', wasEdited: true, originalQuestion: 'Old?', originalAnswer: 'Old.' }),
    ]);
    expect(item).toMatchObject({ tab: 'review', edited: true, original: { question: 'Old?', answer: 'Old.' } });
  });

  it('hides a section nobody filled in and the note an import leaves', () => {
    const [item] = toCourseQuestions([
      record('a', {
        sourceSection: 'General',
        reviewNotes: 'Imported as approved by the staff member who authored it.',
      }),
    ]);
    expect(item).toMatchObject({ section: '', note: '' });
  });
});

describe('searching by number', () => {
  it.each([
    ['12', [12]],
    ['#12', [12]],
    ['3, 8 and 12', [3, 8, 12]],
    ['Questions 3, 8', [3, 8]],
    ['5-7', [5, 6, 7]],
    ['5 to 7', [5, 6, 7]],
  ])('reads %s', (search, numbers) => {
    expect([...numbersIn(search)!]).toEqual(numbers);
  });

  it.each(['late work', 'week 10', 'and', ''])('leaves %j as words', (search) => {
    expect(numbersIn(search)).toBeNull();
  });

  it('matches the whole number, not a part of it', () => {
    const [first] = toCourseQuestions([record('a')]);
    expect(matchesSearch({ ...first!, number: 12 }, '1')).toBe(false);
    expect(matchesSearch({ ...first!, number: 12 }, '12')).toBe(true);
  });
});

describe('questionsAsText', () => {
  it('has the number, state, question, answer and syllabus text of each', () => {
    const items = toCourseQuestions([
      record('b', { reviewStatus: 'approved', evidenceQuote: undefined, sourceSection: 'General' }),
      record('a', { evidenceQuote: 'Late work loses 10 percent.', reviewNotes: 'Check this' }),
    ]);
    expect(questionsAsText(items, { course: 'DEMO 101', tab: 'all', date: new Date(2026, 11, 25) })).toBe(
      [
        'DEMO 101',
        'All questions, 2 questions, 25 December 2026',
        '',
        'Question 1',
        'State: To review',
        'Question: Question a?',
        'Answer: Answer a.',
        'Syllabus (Late work): Late work loses 10 percent.',
        'Note: Check this',
        '',
        'Question 2',
        'State: Approved',
        'Question: Question b?',
        'Answer: Answer b.',
        'Syllabus: no text was saved with this question',
        '',
      ].join('\n'),
    );
  });
});
