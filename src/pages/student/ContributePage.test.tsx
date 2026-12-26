/** @vitest-environment jsdom */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import type { SeedExample } from '../../types';

const addSeedMock = vi.fn();
const deleteSeedMock = vi.fn();
let seeds: SeedExample[] = [];

vi.mock('../../hooks/useSeedExamples', () => ({
  useSeedExamples: () => ({
    seeds,
    loading: false,
    error: null,
    retry: vi.fn(),
    saving: false,
    addSeed: addSeedMock,
    deleteSeed: deleteSeedMock,
  }),
}));

const fetchSyllabusSections = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({ fetchSyllabusSections, ApiError: class extends Error {} }));
vi.mock('../../context/CourseContext', () => ({
  useCourseId: () => 'css-360-winter-2026-a7rp',
}));

import { ContributePage } from './ContributePage';

const QUESTION = 'How much of my grade comes from the final project?';
const ANSWER = 'The final project is worth 30% of the overall course grade.';

function fillAndSubmit(question = QUESTION, answer = ANSWER) {
  fireEvent.change(screen.getByRole('textbox', { name: /Your question/ }), {
    target: { value: question },
  });
  fireEvent.change(screen.getByLabelText(/The answer you would expect/), {
    target: { value: answer },
  });
  fireEvent.click(screen.getByRole('button', { name: /Add question/ }));
}

beforeEach(() => {
  vi.clearAllMocks();
  seeds = [];
  addSeedMock.mockResolvedValue(undefined);
  deleteSeedMock.mockResolvedValue(undefined);
  fetchSyllabusSections.mockResolvedValue(['Grading', 'Late work']);
});

afterEach(() => {
  cleanup();
});

describe('ContributePage', () => {
  it('never asks a student for their name', () => {
    render(<ContributePage />);

    expect(screen.queryByLabelText(/name/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Your name is not saved/i)).toBeInTheDocument();
  });

  it('uses no research or pipeline vocabulary', () => {
    render(<ContributePage />);

    expect(document.body.textContent).not.toMatch(
      /seed|dataset|fine-tun|validation score|difficulty/i,
    );
  });

  it('requires a question and an answer', async () => {
    render(<ContributePage />);

    fireEvent.click(screen.getByRole('button', { name: /Add question/ }));

    expect(await screen.findByText('Type your question.')).toBeInTheDocument();
    expect(
      screen.getByText('Type the answer you would expect.'),
    ).toBeInTheDocument();
    expect(addSeedMock).not.toHaveBeenCalled();
  });

  it('saves a record in the existing stored shape', async () => {
    render(<ContributePage />);
    fillAndSubmit();

    await waitFor(() => {
      expect(addSeedMock).toHaveBeenCalledTimes(1);
    });

    const saved = addSeedMock.mock.calls[0][0] as SeedExample;
    expect(saved.instruction).toBe(QUESTION);
    expect(saved.response).toBe(ANSWER);
    // origin drives the existing delete-all-user behaviour; it must not change.
    expect(saved.origin).toBe('user');
    // Fields the student no longer sets still carry safe defaults.
    expect(saved.difficulty).toBe('Medium');
    expect(saved.directlyAnswered).toBe(true);
    expect(saved.category).toBe('General');
    expect(saved.sourceSection).toBe('Not specified');
    expect(typeof saved.id).toBe('string');
    // No identity is attached to a contribution.
    expect(Object.keys(saved)).not.toContain('author');
    expect(Object.keys(saved)).not.toContain('participantId');
  });

  it('offers the parts of the syllabus on a press, and the ones that match while typing', async () => {
    render(<ContributePage />);
    const field = screen.getByRole('combobox', { name: /Where in the syllabus/ });
    await waitFor(() => {
      fireEvent.click(field);
      expect(field).toHaveAttribute('aria-expanded', 'true');
    });
    const options = () => screen.getAllByRole('option').map((option) => option.textContent);
    expect(options()).toEqual(['Grading', 'Late work']);

    fireEvent.change(field, { target: { value: 'late' } });
    expect(options()).toEqual(['Late work']);
    fireEvent.click(screen.getByRole('option', { name: 'Late work' }));
    expect(field).toHaveValue('Late work');
    expect(field).toHaveAttribute('aria-expanded', 'false');

    fillAndSubmit();
    await waitFor(() => expect(addSeedMock).toHaveBeenCalled());
    expect(addSeedMock.mock.calls[0][0].sourceSection).toBe('Late work');
  });

  it('picks a part with the keys, and takes anything else that is typed', async () => {
    render(<ContributePage />);
    const field = screen.getByRole('combobox', { name: /Where in the syllabus/ });
    await waitFor(() => {
      fireEvent.click(field);
      expect(field).toHaveAttribute('aria-expanded', 'true');
    });
    fireEvent.keyDown(field, { key: 'ArrowUp' });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveValue('Late work');

    fireEvent.change(field, { target: { value: 'Page 3' } });
    expect(field).toHaveAttribute('aria-expanded', 'false');
    expect(field).toHaveValue('Page 3');
    expect(addSeedMock).not.toHaveBeenCalled();
  });

  it('rejects a question that has already been contributed', async () => {
    seeds = [
      {
        id: 'seed-1',
        instruction: QUESTION,
        response: 'Existing answer that is long enough to be valid.',
        category: 'Grading',
        sourceSection: 'Grading',
        difficulty: 'Medium',
        directlyAnswered: true,
        origin: 'user',
      },
    ];

    render(<ContributePage />);
    fillAndSubmit();

    expect(
      await screen.findByText('This question is already in the course.'),
    ).toBeInTheDocument();
    expect(addSeedMock).not.toHaveBeenCalled();
  });

  it('does not list other students\u2019 contributions', () => {
    // A classmate's approved question can reach the page (it is course
    // content); it is never listed as this student's.
    seeds = [
      {
        id: 'someone-else',
        instruction: 'A classmate question that must stay private',
        response: 'An answer another student wrote for this course.',
        category: 'Policies',
        sourceSection: 'Late work',
        difficulty: 'Medium',
        directlyAnswered: true,
        origin: 'user',
        reviewStatus: 'approved',
      },
    ];

    render(<ContributePage />);

    expect(
      screen.queryByText('A classmate question that must stay private'),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Your questions' })).toBeNull();
  });

  it('lists what this student added and confirms before removing one', async () => {
    // Ownership is the backend's `mine` flag on the participant's own view,
    // not anything remembered in this tab.
    seeds = [
      {
        id: 'seed-1',
        instruction: 'What is the late policy?',
        response: 'Late work may be submitted within 24 hours.',
        category: 'Policies',
        sourceSection: 'Late work',
        difficulty: 'Medium',
        directlyAnswered: true,
        origin: 'user',
        mine: true,
      },
    ];

    render(<ContributePage />);

    expect(screen.getByText('What is the late policy?')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Remove/ }));

    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveAccessibleName('Remove this question?');
    expect(deleteSeedMock).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(deleteSeedMock).toHaveBeenCalledWith('seed-1');
    });
  });

  it('handles an older record that has no section recorded', () => {
    seeds = [
      {
        id: 'seed-legacy',
        instruction: 'Older question with no section',
        response: 'An answer stored before sections were captured.',
        category: 'General',
        sourceSection: 'Not specified',
        difficulty: 'Medium',
        directlyAnswered: true,
        origin: 'user',
        mine: true,
      },
    ];

    render(<ContributePage />);

    expect(screen.getByText('Older question with no section')).toBeInTheDocument();
    expect(screen.queryByText('Not specified')).not.toBeInTheDocument();
  });

  it('says a question was added beside the button that added it', async () => {
    render(<ContributePage />);
    fillAndSubmit();

    const added = (await screen.findByText('Thanks, your question is added.')).closest('[role="status"]')!;
    const button = screen.getByRole('button', { name: /Add question/ });
    expect(button.compareDocumentPosition(added)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // Not the first field, which would scroll the message off a phone's screen.
    expect(button).toHaveFocus();
  });

  it('keeps what was typed and explains when adding fails', async () => {
    addSeedMock.mockRejectedValue(new Error('boom'));
    render(<ContributePage />);
    fillAndSubmit();

    expect(await screen.findByText('Your question was not saved. Try again in a moment.')).toBeInTheDocument();
    expect(screen.queryByText('Thanks, your question is added.')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Your question/ })).toHaveValue(QUESTION);
  });

  it('shows a failed removal on that question, not on the form', async () => {
    seeds = [
      {
        id: 'seed-mine',
        instruction: QUESTION,
        response: ANSWER,
        category: 'General',
        sourceSection: 'Grading',
        difficulty: 'Medium',
        directlyAnswered: true,
        origin: 'user',
        mine: true,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    deleteSeedMock.mockRejectedValue(new Error('boom'));
    render(<ContributePage />);

    fireEvent.click(screen.getByRole('button', { name: /^Remove/ }));
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }),
    );

    const list = screen.getByRole('list', { name: 'Your questions' });
    expect(await within(list).findByText('This question was not removed. Try again in a moment.')).toBeInTheDocument();
    expect(screen.queryByText('Your question was not saved. Try again in a moment.')).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('takes "Added" away when the next question is refused, and goes to the error', async () => {
    render(<ContributePage />);
    fillAndSubmit();
    await screen.findByText('Thanks, your question is added.');

    fireEvent.change(screen.getByRole('textbox', { name: /Your question/ }), { target: { value: 'Short' } });
    fireEvent.click(screen.getByRole('button', { name: /Add question/ }));

    expect(screen.queryByText('Thanks, your question is added.')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Your question/ })).toHaveFocus();
    expect(addSeedMock).toHaveBeenCalledTimes(1);
  });

  it('says which question was not removed when two removals overlap', async () => {
    const one = (id: string, instruction: string): SeedExample => ({
      id,
      instruction,
      response: ANSWER,
      category: 'General',
      sourceSection: 'Grading',
      difficulty: 'Medium',
      directlyAnswered: true,
      origin: 'user',
      mine: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    seeds = [one('a', 'What is question A about?'), one('b', 'What is question B about?')];
    let failA: (error: Error) => void = () => undefined;
    deleteSeedMock.mockImplementation((id: string) =>
      id === 'a' ? new Promise((_resolve, reject) => (failA = reject)) : Promise.resolve(),
    );
    render(<ContributePage />);
    for (const at of [0, 1]) {
      fireEvent.click(screen.getAllByRole('button', { name: /^Remove/ })[at]);
      const dialog = await screen.findByRole('alertdialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    }
    failA(new Error('boom'));

    const item = (await screen.findByText('This question was not removed. Try again in a moment.')).closest('li')!;
    expect(item).toHaveTextContent('question A');
    expect(screen.queryByText('Your question was not saved. Try again in a moment.')).not.toBeInTheDocument();
  });

  it('takes a typed part of the syllabus when the list cannot be loaded', async () => {
    fetchSyllabusSections.mockRejectedValue(new Error('down'));
    render(<ContributePage />);
    fireEvent.change(screen.getByLabelText(/Where in the syllabus/), { target: { value: 'Week 3' } });
    fillAndSubmit();
    await waitFor(() => expect(addSeedMock).toHaveBeenCalled());
    expect(addSeedMock.mock.calls[0]![0].sourceSection).toBe('Week 3');
  });

  it('says what the instructor decided, and lets only an undecided question go', () => {
    const one = (id: string, reviewStatus: string): SeedExample => ({
      id, instruction: `Question ${id}?`, response: ANSWER, category: 'General', sourceSection: 'Grading',
      difficulty: 'Medium', directlyAnswered: true, origin: 'user', mine: true, reviewStatus,
    });
    seeds = [one('a', 'generated'), one('b', 'approved'), one('c', 'rejected'), one('d', 'edited')];
    render(<ContributePage />);
    const texts = within(screen.getByRole('list', { name: 'Your questions' })).getAllByRole('listitem').map((item) => item.textContent);
    expect(texts[0]).toContain('Waiting for your instructor');
    expect(texts[1]).toContain('Approved by your instructor');
    expect(texts[2]).toContain('Not used by your instructor');
    expect(screen.getAllByRole('button', { name: /^Remove/ })).toHaveLength(1);
  });

  it('explains why a question stays when it was decided in the meantime', async () => {
    seeds = [{ id: 'a', instruction: QUESTION, response: ANSWER, category: 'General', sourceSection: 'Grading', difficulty: 'Medium', directlyAnswered: true, origin: 'user', mine: true }];
    deleteSeedMock.mockRejectedValue(Object.assign(new Error('x'), { status: 409 }));
    render(<ContributePage />);
    fireEvent.click(screen.getByRole('button', { name: /^Remove/ }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText(/already looked at this question/)).toBeInTheDocument();
  });
});
