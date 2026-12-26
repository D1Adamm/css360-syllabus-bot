/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

/**
 * The Professor "Ask questions" tab: a course's staff comparing the four
 * approaches on their own question, with no class code.
 *
 * Held here: the four requests go out for the course in the URL, each card
 * reports its own answer or failure (and which model answered), and nothing
 * is kept that the study reads — no evaluation, no contribution, and no run
 * in the session storage the student Evaluate page reads from.
 */

const COURSE = vi.hoisted(() => 'css360e-autumn-2026-c08m');

const api = vi.hoisted(() => ({
  generateBaseModel: vi.fn(),
  generateRag: vi.fn(),
  generateFineTuned: vi.fn(),
  generateFineTunedRag: vi.fn(),
  listCourseSeeds: vi.fn(),
}));

vi.mock('../../lib/api', () => ({
  ApiError: class ApiError extends Error {},
  ...api,
}));

const research = vi.hoisted(() => ({
  createEvaluation: vi.fn(),
  previewEvaluation: vi.fn(),
  createSeed: vi.fn(),
}));

vi.mock('../../lib/evaluationsDb', () => ({
  createEvaluation: research.createEvaluation,
  previewEvaluation: research.previewEvaluation,
  subscribeToEvaluations: vi.fn(() => () => undefined),
  deleteEvaluation: vi.fn(),
}));

vi.mock('../../lib/seedExamplesDb', async () => {
  const actual = await vi.importActual<typeof import('../../lib/seedExamplesDb')>(
    '../../lib/seedExamplesDb',
  );
  return { ...actual, createSeedExample: research.createSeed };
});

import { CourseRoute } from '../../components/CourseRoute';
import { ApiError } from '../../lib/api';
import { SessionProvider, type Session } from '../../context/SessionContext';
import { ProfessorAskPage } from './ProfessorAskPage';

const PROFESSOR: Session = {
  user: { userId: 'u-prof', email: 'p@uw.edu', displayName: 'Prof', role: 'professor', courseIds: [COURSE] },
  participants: [],
};

const ADMIN: Session = {
  user: { userId: 'u-admin', email: 'a@uw.edu', displayName: 'Admin', role: 'admin', courseIds: [] },
  participants: [],
};

function renderAsk(session: Session = PROFESSOR) {
  return render(
    <MemoryRouter initialEntries={[`/professor/course/${COURSE}/ask`]}>
      <SessionProvider initialSession={session}>
        <Routes>
          <Route path="/professor/course/:courseId" element={<CourseRoute />}>
            <Route path="ask" element={<ProfessorAskPage />} />
          </Route>
        </Routes>
      </SessionProvider>
    </MemoryRouter>,
  );
}

function ask(question = 'When are office hours?') {
  fireEvent.change(screen.getByLabelText('Your question about this course'), {
    target: { value: question },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
}

function card(label: string): HTMLElement {
  return screen.getByRole('heading', { level: 2, name: label }).closest('article') as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  api.listCourseSeeds.mockResolvedValue({ courseId: COURSE, count: 0, seeds: [] });
  api.generateBaseModel.mockResolvedValue({ answer: 'Base answer.', model: 'llama3.2:3b', responseType: 'base' });
  api.generateRag.mockResolvedValue({
    courseId: COURSE, answer: 'RAG answer.', model: 'llama3.2:3b', responseType: 'rag', retrievedChunks: [],
    sources: [{ chunkId: 'c1', sectionTitle: 'Office Hours', text: 'Tuesdays 2-3pm', score: 0.9 }],
  });
  api.generateFineTuned.mockResolvedValue({
    answer: 'Fine-tuned answer.', model: 'css360e-v1:latest', modelVersion: 'v1', responseType: 'fineTuned',
    adapterLoaded: true,
  });
  api.generateFineTunedRag.mockResolvedValue({
    courseId: COURSE, answer: 'Combined answer.', model: 'css360e-v1:latest', modelVersion: 'v1',
    responseType: 'fineTunedRag', adapterLoaded: true, sources: [], retrievedChunks: [],
  });
});

afterEach(() => {
  cleanup();
});

describe('ProfessorAskPage', () => {
  it('says the answers are not saved before anything is asked', async () => {
    renderAsk();
    expect(await screen.findByText(/Only you see this.*not saved/)).toBeInTheDocument();
  });

  it('asks all four approaches for this course, with no class code, and keeps nothing', async () => {
    renderAsk();
    ask();

    expect(await screen.findByText('Combined answer.')).toBeInTheDocument();
    await screen.findByText('Base answer.');
    await screen.findByText('RAG answer.');
    await screen.findByText('Fine-tuned answer.');
    for (const generate of Object.values(api).filter((fn) => fn !== api.listCourseSeeds)) {
      expect(generate).toHaveBeenCalledTimes(1);
      expect(generate.mock.calls[0][0]).toBe(COURSE);
      expect(generate.mock.calls[0][1]).toBe('When are office hours?');
    }

    // Which model and version answered, per card.
    expect(within(card('Fine-Tuned')).getByText('Answered by css360e-v1:latest · v1')).toBeInTheDocument();
    expect(within(card('Base')).getByText('Answered by llama3.2:3b')).toBeInTheDocument();

    // Sources are shown as on the student page.
    expect(within(card('RAG')).getByText('Office Hours')).toBeInTheDocument();
    // The part's text stays folded away until somebody presses its name.
    const passage = within(card('RAG')).getByText('Tuesdays 2-3pm');
    expect(passage).not.toBeVisible();
    expect(passage.closest('details')).not.toHaveAttribute('open');

    // Nothing for the study: no rating, no contribution, no run for the student page to find.
    expect(research.createEvaluation).not.toHaveBeenCalled();
    expect(research.previewEvaluation).not.toHaveBeenCalled();
    expect(research.createSeed).not.toHaveBeenCalled();
    expect(window.sessionStorage.length).toBe(0);
    expect(screen.queryByRole('button', { name: /Submit rating/ })).toBeNull();
  });

  it('reports a failed condition on its own card and keeps the other answers', async () => {
    api.generateFineTuned.mockRejectedValue(
      new ApiError('Fine-tuned inference service is unavailable. Check that the service is running.'),
    );
    renderAsk();
    ask();

    await screen.findByText('Combined answer.');
    await waitFor(() =>
      expect(within(card('Fine-Tuned')).getByText(/temporarily unavailable/)).toBeInTheDocument(),
    );
    // A professor is not shown infrastructure.
    expect(within(card('Fine-Tuned')).queryByText(/inference service/)).toBeNull();
    expect(within(card('Base')).getByText('Base answer.')).toBeInTheDocument();
  });

  it("gives an administrator the backend's own reason", async () => {
    api.generateFineTuned.mockRejectedValue(
      new ApiError('Fine-tuned inference service is unavailable. Check that the service is running.'),
    );
    renderAsk(ADMIN);
    ask();

    await waitFor(() =>
      expect(within(card('Fine-Tuned')).getByText(/inference service is unavailable/)).toBeInTheDocument(),
    );
  });

  it('sends one set of requests however often Ask is pressed', async () => {
    renderAsk();
    ask();
    fireEvent.click(screen.getByRole('button', { name: /Ask/ }));
    await screen.findByText('Combined answer.');
    expect(api.generateBaseModel).toHaveBeenCalledTimes(1);
    expect(api.generateFineTunedRag).toHaveBeenCalledTimes(1);
  });

  describe('one question at a time', () => {
    const sent = () => api.generateBaseModel.mock.calls.length;

    function holdBase() {
      let release!: () => void;
      api.generateBaseModel.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ answer: 'Base answer.', model: 'llama3.2:3b', responseType: 'base' });
          }),
      );
      return () => release();
    }

    it('ignores every other way to ask until the four answers are in', async () => {
      api.listCourseSeeds.mockResolvedValue({
        courseId: COURSE,
        count: 1,
        seeds: [{ id: 's1', question: 'Is there a textbook?', answer: 'a', reviewStatus: 'approved' }],
      });
      const release = holdBase();
      renderAsk();
      const suggestion = await screen.findByRole('button', { name: 'Is there a textbook?' });
      ask();
      const box = screen.getByLabelText('Your question about this course');
      fireEvent.change(box, { target: { value: 'Another one?' } });
      fireEvent.submit(box.closest('form')!);
      fireEvent.click(suggestion);
      expect(screen.getByRole('button', { name: 'Asking…' })).toBeDisabled();
      expect(sent()).toBe(1);

      release();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Ask' })).toBeEnabled());
      fireEvent.submit(box.closest('form')!);
      expect(sent()).toBe(2);
      release();
      expect(await screen.findByRole('heading', { level: 1, name: 'Another one?' })).toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Ask' })).toBeInTheDocument());
    });

    it('stays locked on the same question after leaving the page and coming back', async () => {
      const release = holdBase();
      const page = renderAsk();
      ask();
      page.unmount();
      renderAsk();
      expect(await screen.findByRole('heading', { level: 1, name: 'When are office hours?' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Asking…' })).toBeDisabled();
      expect(sent()).toBe(1);
      release();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Ask' })).toBeInTheDocument());
      expect(window.sessionStorage.length).toBe(0);
    });

    it('carries on after a reload, asking only for what is missing', async () => {
      window.sessionStorage.setItem(
        `sml.staffAsking.${COURSE}`,
        JSON.stringify({
          owner: 'u-prof',
          question: 'When are office hours?',
          responses: { rag: { text: 'Kept answer.', error: null, sources: [], model: 'llama3.2:3b' } },
        }),
      );
      const release = holdBase();
      renderAsk();
      expect(await screen.findByText('Kept answer.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Asking…' })).toBeDisabled();
      expect(sent()).toBe(1);
      expect(api.generateRag).not.toHaveBeenCalled();
      release();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Ask' })).toBeInTheDocument());
    });

    it('never shows one person the question of another', async () => {
      window.sessionStorage.setItem(
        `sml.staffAsking.${COURSE}`,
        JSON.stringify({ owner: 'someone-else', question: 'A private question?', responses: {} }),
      );
      renderAsk();
      expect(await screen.findByRole('button', { name: 'Ask' })).toBeInTheDocument();
      expect(screen.queryByText('A private question?')).not.toBeInTheDocument();
      expect(sent()).toBe(0);
    });
  });
});
