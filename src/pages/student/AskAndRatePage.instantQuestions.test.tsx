/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

/**
 * Prepared questions come first among the suggestions, and when the server
 * turns an answer away as too busy, they are offered right there.
 */

const listCourseSeeds = vi.fn();
const fetchInstantQuestions = vi.fn();
const generate = vi.fn();

vi.mock('../../lib/api', () => {
  class ApiError extends Error {
    code?: string;
    constructor(message: string, _status?: number, code?: string) {
      super(message);
      this.code = code;
    }
  }
  return {
    ApiError,
    generateBaseModel: (...args: unknown[]) => generate('base', ...args),
    generateRag: (...args: unknown[]) => generate('rag', ...args),
    generateFineTuned: (...args: unknown[]) => generate('fineTuned', ...args),
    generateFineTunedRag: (...args: unknown[]) => generate('fineTunedRag', ...args),
    listCourseSeeds: (...args: unknown[]) => listCourseSeeds(...args),
  };
});

vi.mock('../../lib/classroomPreparation', () => ({
  fetchInstantQuestions: (...args: unknown[]) => fetchInstantQuestions(...args),
}));

import { ApiError } from '../../lib/api';
import { ApiError as HttpError } from '../../lib/httpClient';
import { ComparisonRunProvider } from '../../context/ComparisonRunContext';
import { CourseRoute } from '../../components/CourseRoute';
import { AskAndRatePage } from './AskAndRatePage';

const COURSE_ID = 'css-360-winter-2026-a7rp';

function renderComparePage() {
  return render(
    <MemoryRouter initialEntries={[`/student/course/${COURSE_ID}/compare`]}>
      <ComparisonRunProvider>
        <Routes>
          <Route path="/student/course/:courseId" element={<CourseRoute />}>
            <Route path="compare" element={<AskAndRatePage />} />
          </Route>
        </Routes>
      </ComparisonRunProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  listCourseSeeds.mockResolvedValue({
    seeds: [{ id: '1', question: 'Approved course question?', answer: '', reviewStatus: 'approved' }],
  });
  fetchInstantQuestions.mockResolvedValue(['Prepared question?']);
});

afterEach(() => {
  cleanup();
});

describe('AskAndRatePage instant questions', () => {
  it('puts prepared questions first among the suggestions', async () => {
    renderComparePage();
    await screen.findByRole('button', { name: 'Prepared question?' });
    const chips = Array.from(screen.getByRole('list', { name: 'Suggested questions' }).querySelectorAll('button')).map(
      (chip) => chip.textContent,
    );
    expect(chips).toEqual(['Prepared question?', 'Approved course question?']);
  });

  it('brings a ready question into reach while a similar one is typed', async () => {
    fetchInstantQuestions.mockResolvedValue([
      'Who teaches this?',
      'Where do we meet?',
      'Is there a textbook?',
      'What is the late work policy?',
    ]);
    renderComparePage();
    await screen.findByRole('button', { name: 'Who teaches this?' });
    expect(screen.queryByRole('button', { name: 'What is the late work policy?' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Your question about this course'), {
      target: { value: 'can i hand in work late' },
    });
    const first = screen.getByRole('list', { name: 'Suggested questions' }).querySelector('button');
    expect(first).toHaveTextContent('What is the late work policy?');
  });

  it('offers them as buttons when the server is too busy', async () => {
    generate.mockRejectedValue(
      new (ApiError as unknown as new (m: string, s?: number, c?: string) => Error)(
        'busy',
        503,
        'generation_busy',
      ),
    );
    renderComparePage();
    fireEvent.click(await screen.findByRole('button', { name: 'Approved course question?' }));

    const offers = await screen.findByRole('list', { name: 'Questions that answer right away' });
    expect(offers).toHaveTextContent('Prepared question?');
  });

  it('shows the place in line, and a ready question can be asked instead', async () => {
    fetchInstantQuestions.mockResolvedValue(['Who teaches this?', 'What is the late work policy?']);
    generate.mockImplementation((_which: string, _course: string, question: string) =>
      question.startsWith('Approved')
        ? Promise.reject(new HttpError('busy', 503, 'generation_busy', 20, { ahead: 6, waitSeconds: 230 }))
        : Promise.resolve({ answer: `About: ${question}`, model: 'm', sources: [] }),
    );
    listCourseSeeds.mockResolvedValue({
      seeds: [{ id: '1', question: 'Approved: is late work accepted?', answer: '', reviewStatus: 'approved' }],
    });
    renderComparePage();
    fireEvent.click(await screen.findByRole('button', { name: 'Approved: is late work accepted?' }));

    await screen.findByText("You're in line. 6 people are ahead of you, so this takes about 4 minutes.");
    const offers = await screen.findByRole('list', { name: 'Questions that answer right away' });
    expect(offers).toHaveTextContent('What is the late work policy?');
    expect(offers).not.toHaveTextContent('Who teaches this?');

    fireEvent.click(offers.querySelector('button')!);
    await waitFor(() => expect(screen.getAllByText('About: What is the late work policy?')).toHaveLength(4));
    expect(screen.queryByText(/in line/)).toBeNull();
  });

  it('offers nothing extra when answers arrive normally', async () => {
    generate.mockResolvedValue({ answer: 'An answer.', model: 'm', sources: [] });
    renderComparePage();
    fireEvent.click(await screen.findByRole('button', { name: 'Approved course question?' }));
    await waitFor(() => expect(generate).toHaveBeenCalledTimes(4));
    expect(screen.queryByRole('list', { name: 'Questions that answer right away' })).toBeNull();
  });
});
