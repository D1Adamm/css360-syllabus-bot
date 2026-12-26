/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  review: vi.fn(),
  importFile: vi.fn(),
  create: vi.fn(),
  remove: vi.fn(),
  download: vi.fn(),
  metadata: { current: null as unknown },
}));

vi.mock('../../lib/api', () => ({
  ApiError: class ApiError extends Error {},
  listCourseSeeds: mocks.list,
  reviewCourseSeed: mocks.review,
}));
vi.mock('../../lib/classroomPreparation', () => ({ importSeedFile: mocks.importFile }));
vi.mock('../../lib/dbApi', () => ({ createSeed: mocks.create }));
vi.mock('../../lib/seedExamplesDb', () => ({ deleteSeedExample: mocks.remove }));
vi.mock('../../utils/exportData', () => ({ downloadFile: mocks.download }));
vi.mock('../../context/CourseContext', () => ({ useCourseId: () => 'demo-ceramics' }));
vi.mock('../../hooks/useCourseMetadata', () => ({
  useCourseMetadata: () => ({ metadata: mocks.metadata.current }),
}));

import { QuestionsPage } from './QuestionsPage';

interface Seed {
  id: string;
  question: string;
  answer: string;
  category?: string;
  reviewStatus?: string;
  origin?: string;
  factId?: string;
  [key: string]: unknown;
}

/** Oldest first, as the page shows them. The backend sends the newest first. */
const SEEDS: Seed[] = [
  { id: 's1', question: 'Can I submit late?', answer: 'Within 24 hours.', category: 'Late work', evidenceQuote: 'Late work is accepted for 24 hours.' },
  { id: 's2', question: 'Where are office hours?', answer: 'In UW1-360.', category: 'Contact' },
  { id: 's3', question: 'What is graded?', answer: 'Exams and projects.', category: 'Grading' },
  { id: 's4', question: 'Is there a final?', answer: 'Yes.', category: 'Schedule', reviewStatus: 'approved' },
  { id: 's5', question: 'Who is the TA?', answer: 'Ask on Canvas.', category: 'Contact', reviewStatus: 'rejected', origin: 'user' },
  { id: 's6', question: 'When is the exam?', answer: 'Week 10.', category: 'Schedule', reviewStatus: 'edited', wasEdited: true, originalQuestion: 'Exam?', originalAnswer: 'Soon.' },
];

function load(seeds: Seed[] = SEEDS) {
  const records = seeds.map((seed): Seed => ({ reviewStatus: 'generated', origin: 'ai_generated', sourceSection: 'General', ...seed }));
  mocks.list.mockResolvedValue({ count: records.length, seeds: [...records].reverse() });
  mocks.review.mockImplementation(async (_course: string, id: string, body: Record<string, string>) => {
    const before = records.find((record) => record.id === id)!;
    const changed = body.question !== undefined && (body.question !== before.question || body.answer !== before.answer);
    return { seed: { ...before, ...body, wasEdited: Boolean(before.wasEdited) || changed, originalQuestion: before.question, originalAnswer: before.answer } };
  });
}

const show = async () => {
  render(<QuestionsPage />);
  await screen.findByRole('list', { name: 'Questions' });
};
const row = (number: number) => screen.getByRole('listitem', { name: `Question ${number}` });
const shown = () =>
  screen.getAllByRole('listitem').flatMap((item) => item.getAttribute('aria-label')?.match(/^Question (\d+)$/)?.[1] ?? []);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const statuses = () => mocks.review.mock.calls.map(([, id, body]) => [id, body.reviewStatus]);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.metadata.current = { name: 'demo 220', title: 'Ceramics' };
  load();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('QuestionsPage', () => {
  it('opens on what waits, edited ones included, with numbers from the whole course', async () => {
    await show();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('4 questions to check');
    expect(shown()).toEqual(['1', '2', '3', '6']);
    expect(row(1)).toHaveTextContent('Within 24 hours.');
    expect(row(1)).toHaveTextContent('Late work is accepted for 24 hours.');
    expect(within(row(6)).getByText('Edited')).toBeInTheDocument();
    expect(within(row(6)).getByText('What this said before you edited it')).toBeInTheDocument();
  });

  it('has one tab for each state and one for all', async () => {
    await show();
    press(/^Approved/);
    expect(shown()).toEqual(['4']);
    press(/^Rejected/);
    expect(shown()).toEqual(['5']);
    press(/^All/);
    expect(shown()).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  it('says a course with nothing to check is done', async () => {
    load([SEEDS[3]!]);
    await show().catch(() => undefined);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Every question is checked');
    expect(screen.getByText('Nothing is waiting for you.')).toBeInTheDocument();
  });

  describe('deciding', () => {
    it('keeps a decided question where it was, and clears it only when asked', async () => {
      await show();
      press('Approve question 1');
      expect(await within(row(1)).findByText('Approved')).toBeInTheDocument();
      expect(statuses()).toEqual([['s1', 'approved']]);
      expect(shown()).toEqual(['1', '2', '3', '6']);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('3 questions to check');
      press('Clear decided');
      expect(shown()).toEqual(['2', '3', '6']);
    });

    it('undoes a decision, but not with the second half of a double click', async () => {
      await show();
      press('Reject question 6');
      await within(row(6)).findByText('Rejected');
      const undo = screen.getByRole('button', { name: 'Undo question 6' });
      await waitFor(() => expect(undo).toBeEnabled());
      fireEvent.click(undo);
      expect(mocks.review).toHaveBeenCalledTimes(1);
      const later = Date.now() + 5000;
      const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
      fireEvent.click(undo);
      clock.mockRestore();
      // Back to what it was before: edited, not new.
      expect(await screen.findByRole('button', { name: 'Approve question 6' })).toBeInTheDocument();
      expect(statuses()).toEqual([['s6', 'rejected'], ['s6', 'edited']]);
    });

    it('does not take the second half of a double click on Undo for a new decision', async () => {
      await show();
      press('Reject question 6');
      await within(row(6)).findByText('Rejected');
      const later = Date.now() + 5000;
      const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
      press('Undo question 6');
      const reject = await screen.findByRole('button', { name: 'Reject question 6' });
      await waitFor(() => expect(reject).toBeEnabled());
      fireEvent.click(reject);
      expect(mocks.review).toHaveBeenCalledTimes(2);
      clock.mockReturnValue(later + 5000);
      fireEvent.click(reject);
      clock.mockRestore();
      expect(mocks.review).toHaveBeenCalledTimes(3);
    });

    it('says on the row that a save failed, and leaves the question waiting', async () => {
      await show();
      mocks.review.mockRejectedValueOnce(new Error('down'));
      press('Approve question 2');
      expect(await within(row(2)).findByRole('alert')).toHaveTextContent('Not saved.');
      expect(within(row(2)).getByRole('button', { name: 'Approve question 2' })).toBeEnabled();
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('4 questions to check');
    });

    it('takes no decision just after the list has moved under the pointer', async () => {
      let top = 100;
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ top }) as DOMRect);
      await show();
      top = 180;
      fireEvent.click(screen.getByLabelText('Select question 1'));
      press('Approve question 1');
      expect(mocks.review).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    });

    it('lists questions about one fact like any others, with nothing between them', async () => {
      load([{ ...SEEDS[0]!, factId: 'f' }, { ...SEEDS[1]!, factId: 'f' }, SEEDS[2]!]);
      await show();
      expect(within(screen.getByRole('list', { name: 'Questions' })).getAllByRole('checkbox')).toHaveLength(3);
      expect(shown()).toEqual(['1', '2', '3']);
      expect(screen.queryByText(/same thing/)).toBeNull();
      expect(screen.queryByRole('button', { name: /^Approve (both|all)/ })).toBeNull();
    });
  });

  describe('editing', () => {
    it('edits in place and approves in one save', async () => {
      await show();
      press('Edit question 3');
      expect(screen.getByLabelText('Question')).toHaveFocus();
      fireEvent.change(screen.getByLabelText('Answer'), { target: { value: ' Exams only. ' } });
      fireEvent.change(screen.getByLabelText(/Note to yourself/), { target: { value: 'Asked in class' } });
      press('Save and approve');
      await waitFor(() => expect(screen.queryByLabelText('Answer')).not.toBeInTheDocument());
      expect(mocks.review).toHaveBeenCalledWith('demo-ceramics', 's3', {
        reviewStatus: 'approved', question: 'What is graded?', answer: 'Exams only.', reviewNotes: 'Asked in class',
      });
      expect(row(3)).toHaveTextContent('Your note: Asked in class');
      expect(shown()).toEqual(['1', '2', '3', '6']);
    });

    it('keeps what was typed when the save fails', async () => {
      await show();
      press('Edit question 3');
      fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'New words' } });
      mocks.review.mockRejectedValueOnce(new Error('down'));
      press('Save changes');
      expect(await within(row(3)).findByRole('alert')).toBeInTheDocument();
      expect(screen.getByLabelText('Answer')).toHaveValue('New words');
    });

    it('keeps an approved question approved', async () => {
      await show();
      press(/^Approved/);
      press('Edit question 4');
      expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
      press('Save');
      await waitFor(() => expect(statuses()).toEqual([['s4', 'approved']]));
    });
  });

  describe('finding', () => {
    const search = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } });

    it('finds by number and by word', async () => {
      await show();
      search('2, 6');
      expect(shown()).toEqual(['2', '6']);
      search('exams and');
      expect(shown()).toEqual(['3']);
    });

    it('leads to a question that is under another tab', async () => {
      await show();
      search('4');
      expect(screen.getByText('Question 4 is under Approved.')).toBeInTheDocument();
      press('Show it');
      expect(shown()).toEqual(['4']);
    });

    it('leads there when it was looked for by its words too', async () => {
      await show();
      search(String(SEEDS[3]!.question ?? SEEDS[3]!.instruction));
      expect(screen.getByText('Question 4 is under Approved.')).toBeInTheDocument();
    });

    it('filters by category and clears', async () => {
      await show();
      press('Filter');
      press('Contact');
      expect(shown()).toEqual(['2']);
      search('nothing like this');
      press('Clear search and filter');
      expect(shown()).toEqual(['1', '2', '3', '6']);
    });
  });

  describe('download', () => {
    it('saves the tab on screen, whatever the search', async () => {
      await show();
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: '2' } });
      press('Download');
      const [text, name] = mocks.download.mock.calls[0]!;
      expect(name).toBe('DEMO 220 questions, to review.txt');
      expect(text.match(/^Question \d+$/gm)).toEqual(['Question 1', 'Question 2', 'Question 3', 'Question 6']);
    });

    it('saves everything from All', async () => {
      await show();
      press(/^All/);
      press('Download');
      expect(mocks.download.mock.calls[0]![0].match(/^Question \d+$/gm)).toHaveLength(6);
    });
  });

  describe('several at once', () => {
    const tick = (number: number) => fireEvent.click(screen.getByLabelText(`Select question ${number}`));

    it('approves what is ticked and on screen, and says what it leaves out', async () => {
      await show();
      tick(1);
      tick(2);
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: '1' } });
      expect(screen.getByText('1 selected (1 more not on screen, left as they are)')).toBeInTheDocument();
      press('Approve selected');
      await within(row(1)).findByText('Approved');
      expect(statuses()).toEqual([['s1', 'approved']]);
    });

    it('asks before rejecting, and can be cancelled', async () => {
      await show();
      fireEvent.click(screen.getByLabelText('Select all 4'));
      press('Reject selected');
      const question = screen.getByRole('alertdialog', { name: 'Reject 4 questions?' });
      fireEvent.keyDown(document.body, { key: 'a' });
      fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
      expect(mocks.review).not.toHaveBeenCalled();
      press('Reject selected');
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Reject' }));
      await waitFor(() => expect(mocks.review).toHaveBeenCalledTimes(4));
    });

    it('keeps the ones that failed ticked, and says so', async () => {
      await show();
      tick(1);
      tick(2);
      mocks.review.mockRejectedValueOnce(new Error('down'));
      press('Approve selected');
      await screen.findByText('1 selected');
      expect(screen.getByLabelText('Select question 1')).toBeChecked();
      expect(screen.getByRole('status')).toHaveTextContent(/1/);
    });

    it('forgets a tick when the question was decided some other way', async () => {
      await show();
      tick(1);
      press('Approve question 1');
      await within(row(1)).findByText('Approved');
      expect(screen.getByText('0 selected')).toBeInTheDocument();
    });
  });

  describe('keys', () => {
    const key = (name: string, extra = {}) => act(() => void fireEvent.keyDown(document.body, { key: name, ...extra }));

    it('moves, decides one question a press, and opens the editor', async () => {
      await show();
      key('ArrowDown');
      expect(row(1)).toHaveAttribute('data-focused', 'true');
      key('a');
      key('a', { repeat: true });
      expect(row(2)).toHaveAttribute('data-focused', 'true');
      key('r');
      await waitFor(() => expect(statuses()).toEqual([['s1', 'approved'], ['s2', 'rejected']]));
      key('e');
      expect(within(row(3)).getByLabelText('Answer')).toBeInTheDocument();
    });

    it('does nothing while someone types', async () => {
      await show();
      key('ArrowDown');
      fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'a' });
      expect(mocks.review).not.toHaveBeenCalled();
    });
  });

  describe('adding and deleting', () => {
    it('imports a spreadsheet and shows a problem without losing the window', async () => {
      await show();
      press('Add');
      press('Import questions');
      const add = screen.getByRole('button', { name: 'Add these questions' });
      const choose = (text: string) =>
        fireEvent.change(screen.getByLabelText('File of questions'), {
          target: { files: [Object.assign(new File([text], 'q.csv'), { text: async () => text })] },
        });
      choose('When?,Monday.');
      fireEvent.click(add);
      expect(await screen.findByRole('alert')).toHaveTextContent(/column named Question/);
      mocks.importFile.mockResolvedValue({ inserted: 1, skipped: 2, failed: 0 });
      choose('Question,Answer\nWhen?,Monday.');
      fireEvent.click(add);
      expect(await screen.findByText('1 question added to Approved, 2 already in the course.')).toBeInTheDocument();
      expect(mocks.importFile).toHaveBeenCalledWith('demo-ceramics', '[{"question":"When?","answer":"Monday."}]');
      expect(mocks.list).toHaveBeenCalledTimes(2);
    });

    it('adds a written question as approved', async () => {
      mocks.create.mockResolvedValue({});
      await show();
      press('Add');
      press('Write a question');
      const window = within(screen.getByRole('dialog'));
      fireEvent.change(window.getByLabelText('Question'), { target: { value: 'New?' } });
      fireEvent.change(window.getByLabelText('Answer'), { target: { value: 'Yes.' } });
      fireEvent.click(window.getByRole('button', { name: 'Add question' }));
      await screen.findByText('Your question was added to Approved.');
      expect(mocks.create).toHaveBeenCalledWith(
        'demo-ceramics',
        expect.objectContaining({ instruction: 'New?', response: 'Yes.', origin: 'prototype', reviewStatus: 'approved' }),
      );
    });

    it('deletes only what a person wrote, after asking', async () => {
      await show();
      expect(screen.queryByRole('button', { name: 'More for question 1' })).not.toBeInTheDocument();
      press(/^Rejected/);
      press('More for question 5');
      press('Delete');
      const question = screen.getByRole('alertdialog', { name: 'Delete question 5?' });
      expect(question).toHaveTextContent('move up by one number');
      mocks.remove.mockResolvedValue(undefined);
      fireEvent.click(within(question).getByRole('button', { name: 'Delete' }));
      await screen.findByText('The question was deleted.');
      expect(mocks.remove).toHaveBeenCalledWith('demo-ceramics', 's5');
    });
  });

  describe('when there is nothing to list', () => {
    it('shows a failed load as a problem, never as an empty course', async () => {
      mocks.list.mockRejectedValueOnce(new Error('down'));
      render(<QuestionsPage />);
      expect(await screen.findByText('The questions could not be loaded')).toBeInTheDocument();
      expect(screen.queryByText('No questions yet')).not.toBeInTheDocument();
      press(/try again/i);
      expect(await screen.findByRole('list', { name: 'Questions' })).toBeInTheDocument();
    });

    it('says questions are being written while they are', async () => {
      mocks.metadata.current = { name: 'demo 220', starterSeedGeneration: { status: 'generating' } };
      load([]);
      render(<QuestionsPage />);
      expect(await screen.findByRole('heading', { name: 'Questions are being written' })).toBeInTheDocument();
    });

    it('says how to start when there are none', async () => {
      load([]);
      render(<QuestionsPage />);
      expect(await screen.findByRole('heading', { name: 'No questions yet' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
    });
  });

  it('reads the list again by itself, without closing an open editor', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await show();
    press('Edit question 1');
    load([...SEEDS, { id: 's7', question: 'New one?', answer: 'Yes.' }]);
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(shown()).toEqual(['1', '2', '3', '6', '7']);
    expect(screen.getByLabelText('Answer')).toBeInTheDocument();
  });
});
