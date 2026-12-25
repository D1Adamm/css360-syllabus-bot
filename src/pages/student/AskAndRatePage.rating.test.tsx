/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

const addEvaluationMock = vi.fn();
let saveError: string | null = null;

vi.mock('../../hooks/useEvaluations', () => ({
  useEvaluations: () => ({
    evaluations: [],
    loading: false,
    error: null,
    saving: false,
    saveError,
    addEvaluation: addEvaluationMock,
    deleteEvaluation: vi.fn(),
    clearSaveError: vi.fn(),
  }),
}));

import {
  ComparisonRunProvider,
  type ComparisonRun,
} from '../../context/ComparisonRunContext';
import { CourseProvider } from '../../context/CourseContext';
import { ApiError } from '../../lib/api';
import { AskAndRatePage } from './AskAndRatePage';

const COURSE_ID = 'css-360-winter-2026-a7rp';

function storeRun(run: Partial<ComparisonRun> = {}) {
  const full: ComparisonRun = {
    runId: 'run-1',
    courseId: COURSE_ID,
    question: 'How much of my grade is the final project?',
    matchedComparisonId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    responses: {
      base: { text: 'Base answer text', error: null, sources: [] },
      rag: { text: 'RAG answer text', error: null, sources: ['Grading'] },
      fineTuned: { text: 'Fine-tuned answer text', error: null, sources: [] },
      fineTunedRag: { text: 'Combined answer text', error: null, sources: [] },
    },
    ...run,
  };
  window.sessionStorage.setItem(`sml.run.${COURSE_ID}`, JSON.stringify(full));
  return full;
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[`/student/course/${COURSE_ID}/compare`]}>
      <Routes>
        <Route
          path="/student/course/:courseId/compare"
          element={
            <ComparisonRunProvider>
              <CourseProvider courseId={COURSE_ID}>
                <AskAndRatePage />
              </CourseProvider>
            </ComparisonRunProvider>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

const APPROACHES = ['Base', 'RAG', 'Fine-Tuned', 'Fine-Tuned + RAG'];

function chooseAllCriteria(label = 'Base') {
  fireEvent.click(screen.getByRole('radio', { name: `Most accurate: ${label}` }));
  fireEvent.click(screen.getByRole('radio', { name: `Prefer overall: ${label}` }));
}

const submit = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Submit rating' }));

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  saveError = null;
  addEvaluationMock.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
});

describe('rating the four answers', () => {
  it('has nothing to rate before a question is asked', () => {
    renderPage();
    expect(screen.queryByRole('button', { name: 'Submit rating' })).toBeNull();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
  });

  it('shows the answers of the stored run and offers to rate them', () => {
    storeRun();
    renderPage();

    expect(screen.getByText('Base answer text')).toBeInTheDocument();
    expect(screen.getByText('RAG answer text')).toBeInTheDocument();
    expect(screen.getByText('Fine-tuned answer text')).toBeInTheDocument();
    expect(screen.getByText('Combined answer text')).toBeInTheDocument();
    expect(
      screen.getByText('How much of my grade is the final project?'),
    ).toBeInTheDocument();
  });

  it('asks the same three things about each approach, by its name', () => {
    storeRun();
    renderPage();
    const names = (role: 'radio' | 'checkbox', text: string) =>
      APPROACHES.map((label) => screen.getByRole(role, { name: `${text}: ${label}` }));
    names('radio', 'Most accurate');
    names('radio', 'Prefer overall');
    names('checkbox', 'Says something not in the syllabus');
    expect(screen.getAllByRole('radio')).toHaveLength(8);
    expect(document.body.textContent ?? '').not.toMatch(/most helpful|most concise/i);
    expect(screen.getByPlaceholderText(/What made one answer better/)).toBeInTheDocument();
  });

  it('survives a reload by reading the run back from session storage', () => {
    storeRun();
    const first = renderPage();
    expect(first.getByText('Base answer text')).toBeInTheDocument();
    cleanup();

    // A fresh provider, as if the page had been reloaded.
    renderPage();
    expect(screen.getByText('Base answer text')).toBeInTheDocument();
  });

  it('asks for both choices before saving', async () => {
    storeRun();
    renderPage();

    submit();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Choose the most accurate answer and the answer you prefer overall first.',
      );
    });
    expect(addEvaluationMock).not.toHaveBeenCalled();
  });

  it('stores the run id and question wording alongside the ratings', async () => {
    storeRun();
    renderPage();

    chooseAllCriteria();
    submit();

    await waitFor(() => {
      expect(addEvaluationMock).toHaveBeenCalledTimes(1);
    });

    const saved = addEvaluationMock.mock.calls[0][0];
    expect(saved.runId).toBe('run-1');
    expect(saved.questionText).toBe('How much of my grade is the final project?');
    expect(saved.courseId).toBe(COURSE_ID);
    // Free-text questions get a synthetic id so aggregation still groups them.
    expect(saved.comparisonId).toBe('question-run-1');
    expect(saved.preferredModel).toBe('base');
  });

  it('keeps the predefined comparison id when the question matched an example', async () => {
    storeRun({ matchedComparisonId: 'comparison-2' });
    renderPage();

    chooseAllCriteria();
    submit();

    await waitFor(() => {
      expect(addEvaluationMock).toHaveBeenCalledTimes(1);
    });
    expect(addEvaluationMock.mock.calls[0][0].comparisonId).toBe('comparison-2');
  });

  it('offers to ask again, with the same question, when nothing answered at all', () => {
    storeRun({
      responses: {
        base: { text: '', error: 'Temporarily unavailable.', sources: [] },
        rag: { text: '', error: 'Temporarily unavailable.', sources: [] },
        fineTuned: { text: '', error: 'Temporarily unavailable.', sources: [] },
        fineTunedRag: { text: '', error: 'Temporarily unavailable.', sources: [] },
      },
    });
    renderPage();

    expect(screen.getByText('No answers came through')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ask again' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('final project');
    // A form that cannot be completed is never shown.
    expect(
      screen.queryByRole('button', { name: 'Submit rating' }),
    ).not.toBeInTheDocument();
  });

  it('does not let an approach that failed be chosen as the best', () => {
    storeRun({
      responses: {
        base: { text: '', error: 'This response is temporarily unavailable.', sources: [] },
        rag: { text: 'RAG answer text', error: null, sources: [] },
        fineTuned: { text: 'Fine-tuned answer text', error: null, sources: [] },
        fineTunedRag: { text: 'Combined answer text', error: null, sources: [] },
      },
    });
    renderPage();

    expect(screen.queryByRole('radio', { name: 'Most accurate: Base' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Most accurate: RAG' })).toBeInTheDocument();
  });

  it('confirms the rating was recorded', async () => {
    storeRun();
    renderPage();

    chooseAllCriteria();
    submit();

    expect(
      await screen.findByText('Thanks, your rating is saved'),
    ).toBeInTheDocument();
  });

  it('omits the retired criteria from a new record rather than inventing answers', async () => {
    storeRun();
    renderPage();

    chooseAllCriteria();
    submit();

    await waitFor(() => {
      expect(addEvaluationMock).toHaveBeenCalledTimes(1);
    });

    const saved = addEvaluationMock.mock.calls[0][0];
    expect(saved.mostAccurate).toBe('base');
    expect(saved.preferredModel).toBe('base');
    expect(saved.mostHelpful).toBeUndefined();
    expect(saved.mostConcise).toBeUndefined();
    expect(saved.bestGrounded).toBeUndefined();
  });

  it('records the approaches a student flagged as unsupported', async () => {
    storeRun();
    renderPage();

    chooseAllCriteria();
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    submit();

    await waitFor(() => {
      expect(addEvaluationMock).toHaveBeenCalledTimes(1);
    });
    expect(addEvaluationMock.mock.calls[0][0].hallucinationFlags).toEqual(['base']);
  });

  /* --------------------------------------------------------------------- *
   * What a rating records, and rating once
   *
   * Audit findings B8 and B9 (fixed 2026-11-03). A rating used to store a
   * winner and a run id, but not the answers it was choosing between or the
   * model version that produced them; and nothing stopped the same run being
   * rated twice. The record now carries a snapshot of the four answers, the
   * stored run is marked rated, and the backend's refusal of a second rating
   * is treated as "already rated" rather than as a failure.
   * --------------------------------------------------------------------- */

  it('stores a snapshot of the four answers, with the model and version that produced each', async () => {
    storeRun({
      responses: {
        base: { text: 'Base answer text', error: null, sources: [], model: 'llama3.2:3b' },
        rag: { text: 'RAG answer text', error: null, sources: ['Grading'], model: 'llama3.2:3b' },
        fineTuned: {
          text: 'Fine-tuned answer text',
          error: null,
          sources: [],
          model: 'css-360-ft',
          modelVersion: 'v2',
          engine: 'vm',
        },
        fineTunedRag: { text: '', error: 'This response is temporarily unavailable.', sources: [] },
      },
    });
    renderPage();

    chooseAllCriteria();
    submit();

    await waitFor(() => {
      expect(addEvaluationMock).toHaveBeenCalledTimes(1);
    });
    const saved = addEvaluationMock.mock.calls[0][0];
    expect(saved.responses).toEqual({
      base: {
        text: 'Base answer text',
        error: null,
        sources: [],
        model: 'llama3.2:3b',
        modelVersion: null,
        engine: null,
      },
      rag: {
        text: 'RAG answer text',
        error: null,
        sources: ['Grading'],
        model: 'llama3.2:3b',
        modelVersion: null,
        engine: null,
      },
      fineTuned: {
        text: 'Fine-tuned answer text',
        error: null,
        sources: [],
        model: 'css-360-ft',
        modelVersion: 'v2',
        engine: 'vm',
      },
      fineTunedRag: {
        text: '',
        error: 'This response is temporarily unavailable.',
        sources: [],
        model: null,
        modelVersion: null,
        engine: null,
      },
    });
  });

  it('marks the run rated once saved, so coming back shows the thanks and not the form', async () => {
    storeRun();
    addEvaluationMock.mockResolvedValue({ id: 'evaluation-stored-1' });
    renderPage();

    chooseAllCriteria();
    submit();
    expect(await screen.findByText('Thanks, your rating is saved')).toBeInTheDocument();

    const stored = JSON.parse(window.sessionStorage.getItem(`sml.run.${COURSE_ID}`) ?? 'null');
    expect(stored.ratedAt).toEqual(expect.any(String));
    expect(stored.evaluationId).toBe('evaluation-stored-1');

    // The page is opened again (a reload, or the home page's link).
    cleanup();
    renderPage();
    expect(screen.getByText('You already rated these answers')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit rating' })).not.toBeInTheDocument();
    expect(addEvaluationMock).toHaveBeenCalledTimes(1);
  });

  it("treats the backend's refusal of a second rating as already rated, not as an error", async () => {
    storeRun();
    addEvaluationMock.mockRejectedValue(
      new ApiError('You have already rated this comparison.', 409, 'evaluation_already_recorded'),
    );
    renderPage();

    chooseAllCriteria();
    submit();

    expect(await screen.findByText('You already rated these answers')).toBeInTheDocument();
    expect(screen.queryByText(/was not saved/)).not.toBeInTheDocument();
    const stored = JSON.parse(window.sessionStorage.getItem(`sml.run.${COURSE_ID}`) ?? 'null');
    expect(stored.ratedAt).toEqual(expect.any(String));
    expect(stored.evaluationId).toBeNull();
  });

  it('does not mark a newer run rated when a new comparison settled while the rating was saving', async () => {
    // Comparisons keep running after the student leaves Compare. If Q2 settles
    // during the POST for Q1's rating, the provider has already replaced the
    // stored run; marking it would lock the student out of rating Q2.
    storeRun();
    let resolveSave: (value: unknown) => void = () => undefined;
    addEvaluationMock.mockImplementation(
      () => new Promise((resolve) => { resolveSave = resolve; }),
    );
    renderPage();

    chooseAllCriteria();
    submit();
    await waitFor(() => {
      expect(addEvaluationMock).toHaveBeenCalledTimes(1);
    });

    // Q2 settles and is saved by the provider while the request is in flight.
    const newer = storeRun({ runId: 'run-2', question: 'Is there a final exam?' });
    await act(async () => resolveSave({ id: 'evaluation-stored-1' }));

    expect(screen.queryByText('Thanks, your rating is saved')).toBeNull();
    const stored = JSON.parse(window.sessionStorage.getItem(`sml.run.${COURSE_ID}`) ?? 'null');
    expect(stored.runId).toBe(newer.runId);
    expect(stored.ratedAt).toBeUndefined();
  });

  it('leaves any other save failure as a failure the student can retry', async () => {
    storeRun();
    addEvaluationMock.mockRejectedValue(new ApiError('The backend could not save the evaluation.', 503));
    renderPage();

    chooseAllCriteria();
    submit();

    await waitFor(() => {
      expect(addEvaluationMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole('button', { name: 'Submit rating' })).toBeInTheDocument();
    const stored = JSON.parse(window.sessionStorage.getItem(`sml.run.${COURSE_ID}`) ?? 'null');
    expect(stored.ratedAt).toBeUndefined();
  });

  it('keeps what was chosen when the page is reloaded', () => {
    storeRun();
    renderPage();
    chooseAllCriteria('RAG');
    fireEvent.change(screen.getByLabelText(/Anything else/), { target: { value: 'Half a thought' } });
    cleanup();

    renderPage();
    expect(screen.getByRole('radio', { name: 'Most accurate: RAG' })).toBeChecked();
    expect(screen.getByLabelText(/Anything else/)).toHaveValue('Half a thought');
  });

  it('starts blank for another run', () => {
    storeRun();
    renderPage();
    chooseAllCriteria('RAG');
    cleanup();

    storeRun({ runId: 'run-2', question: 'Is there a final exam?' });
    renderPage();
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio).not.toBeChecked();
    }
  });

  it('asks before a new question throws away an unfinished rating', () => {
    storeRun();
    renderPage();
    chooseAllCriteria();
    const box = screen.getByLabelText('Your question about this course');
    fireEvent.change(box, { target: { value: 'Is there a final exam?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

    expect(screen.getByRole('alert')).toHaveTextContent('not submitted yet');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('final project');
    expect(box).toHaveValue('Is there a final exam?');

    fireEvent.click(screen.getByRole('button', { name: 'Finish the rating' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('radio', { name: 'Most accurate: Base' })).toBeChecked();
  });

  it('shows a failed save beside the button, not at the top of the form', () => {
    storeRun();
    saveError = 'The backend could not save the evaluation.';
    renderPage();

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Your rating was not saved');
    const comment = screen.getByPlaceholderText(/What made one answer better/);
    const button = screen.getByRole('button', { name: 'Submit rating' });
    expect(comment.compareDocumentPosition(alert)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(button.parentElement).toContainElement(alert);
  });
});
