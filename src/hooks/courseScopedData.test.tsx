/** @vitest-environment jsdom */
import { cleanup, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

const {
  subscribeToSeedExamplesMock,
  createSeedExampleMock,
  deleteSeedExampleMock,
  fetchEvaluationsMock,
  createEvaluationMock,
} = vi.hoisted(() => ({
  subscribeToSeedExamplesMock: vi.fn(),
  createSeedExampleMock: vi.fn(),
  deleteSeedExampleMock: vi.fn(),
  fetchEvaluationsMock: vi.fn(),
  createEvaluationMock: vi.fn(),
}));



vi.mock('../lib/seedExamplesDb', async () => {
  const actual = await vi.importActual<typeof import('../lib/seedExamplesDb')>(
    '../lib/seedExamplesDb',
  );
  return {
    ...actual,
    subscribeToSeedExamples: subscribeToSeedExamplesMock,
    createSeedExample: createSeedExampleMock,
    deleteSeedExample: deleteSeedExampleMock,
  };
});

vi.mock('../lib/evaluationsDb', async () => {
  const actual = await vi.importActual<typeof import('../lib/evaluationsDb')>(
    '../lib/evaluationsDb',
  );
  return {
    ...actual,
    fetchEvaluations: fetchEvaluationsMock,
    createEvaluation: createEvaluationMock,
  };
});

vi.mock('../lib/api', () => ({
  ApiError: class ApiError extends Error {},
  generateBaseModel: vi.fn(),
  generateFineTuned: vi.fn(),
  generateFineTunedRag: vi.fn(),
  generateRag: vi.fn(),
  listCourseSeeds: vi.fn(async () => ({ seeds: [] })),
  fetchSyllabusSections: vi.fn(async () => []),
}));

import { ComparisonRunProvider } from '../context/ComparisonRunContext';
import { CourseProvider } from '../context/CourseContext';
import { ContributePage } from '../pages/student/ContributePage';
import { ProfessorResultsPage } from '../pages/professor/ProfessorResultsPage';

function mockSeedSubscription(courseId: string) {
  subscribeToSeedExamplesMock.mockImplementation(
    (
      receivedCourseId: string,
      onData: (seeds: unknown[]) => void,
      _onError: (message: string) => void,
    ) => {
      expect(receivedCourseId).toBe(courseId);
      onData([]);
      return () => undefined;
    },
  );
}

function renderWithCourse(courseId: string, page: React.ReactNode, pathSuffix: string) {
  return render(
    <MemoryRouter initialEntries={[`/course/${courseId}/${pathSuffix}`]}>
      <Routes>
        <Route
          path={`/course/${courseId}/${pathSuffix}`}
          element={
            <ComparisonRunProvider>
              <CourseProvider courseId={courseId}>{page}</CourseProvider>
            </ComparisonRunProvider>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe('course-scoped seed and evaluation data', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createSeedExampleMock.mockResolvedValue(undefined);
    createEvaluationMock.mockResolvedValue({
      id: 'eval-1',
      comparisonId: 'comparison-001',
      mostAccurate: 'rag',
      mostHelpful: 'rag',
      mostConcise: 'rag',
      bestGrounded: 'rag',
      preferredModel: 'rag',
      hallucinationFlags: [],
      createdAt: '2026-01-01T00:00:00.000Z',
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('Seed Data page subscribes to that course’s seed examples', async () => {
    const courseId = 'css360-default';
    mockSeedSubscription(courseId);

    renderWithCourse(courseId, <ContributePage />, 'seeds');

    await waitFor(() => {
      expect(subscribeToSeedExamplesMock).toHaveBeenCalledWith(
        courseId,
        expect.any(Function),
        expect.any(Function),
      );
    });
  });

  it('does not share seed examples across different course ids', async () => {
    mockSeedSubscription('course-alpha');
    const first = renderWithCourse('course-alpha', <ContributePage />, 'seeds');
    await waitFor(() => {
      expect(subscribeToSeedExamplesMock).toHaveBeenCalledWith(
        'course-alpha',
        expect.any(Function),
        expect.any(Function),
      );
    });
    first.unmount();

    mockSeedSubscription('course-beta');
    renderWithCourse('course-beta', <ContributePage />, 'seeds');
    await waitFor(() => {
      expect(subscribeToSeedExamplesMock).toHaveBeenCalledWith(
        'course-beta',
        expect.any(Function),
        expect.any(Function),
      );
    });

    const seedCourseIds = subscribeToSeedExamplesMock.mock.calls.map((call) => call[0]);
    expect(seedCourseIds).toEqual(['course-alpha', 'course-beta']);
  });

  it('does not share ratings across different course ids', async () => {
    fetchEvaluationsMock.mockResolvedValue([]);
    const first = renderWithCourse('course-alpha', <ProfessorResultsPage />, 'results');
    await waitFor(() => expect(document.body.textContent).toMatch(/No ratings yet/));
    first.unmount();
    renderWithCourse('course-beta', <ProfessorResultsPage />, 'results');
    await waitFor(() => expect(document.body.textContent).toMatch(/No ratings yet/));
    expect(fetchEvaluationsMock.mock.calls).toEqual([['course-alpha'], ['course-beta']]);
  });
});

describe('course-scoped create/delete helpers via hooks', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Evaluate saves an evaluation scoped to that course', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useEvaluations } = await import('./useEvaluations');

    createEvaluationMock.mockResolvedValue({
      id: 'eval-new',
      comparisonId: 'comparison-001',
      mostAccurate: 'rag',
      mostHelpful: 'rag',
      mostConcise: 'base',
      bestGrounded: 'rag',
      preferredModel: 'rag',
      hallucinationFlags: [],
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <CourseProvider courseId="course-gamma">{children}</CourseProvider>
    );

    const { result } = renderHook(() => useEvaluations(), { wrapper });

    await act(async () => {
      await result.current.addEvaluation({
        id: 'temp',
        comparisonId: 'comparison-001',
        mostAccurate: 'rag',
        mostHelpful: 'rag',
        mostConcise: 'base',
        bestGrounded: 'rag',
        preferredModel: 'rag',
        hallucinationFlags: [],
        createdAt: '2026-01-01T00:00:00.000Z',
      });
    });

    expect(createEvaluationMock).toHaveBeenCalledWith(
      'course-gamma',
      expect.objectContaining({ comparisonId: 'comparison-001' }),
    );
  });

  it('Seed Data creates a seed scoped to that course', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useSeedExamples } = await import('./useSeedExamples');

    subscribeToSeedExamplesMock.mockImplementation(
      (_courseId: string, onData: (seeds: unknown[]) => void) => {
        onData([]);
        return () => undefined;
      },
    );
    createSeedExampleMock.mockResolvedValue(undefined);

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <CourseProvider courseId="course-delta">{children}</CourseProvider>
    );

    const { result } = renderHook(() => useSeedExamples(), { wrapper });

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    await act(async () => {
      await result.current.addSeed({
        id: 'seed-temp',
        instruction: 'When does class meet?',
        response: 'Tuesday and Thursday.',
        category: 'Course Basics',
        sourceSection: 'Course Meetings',
        difficulty: 'Easy',
        directlyAnswered: true,
        origin: 'user',
      });
    });

    expect(createSeedExampleMock).toHaveBeenCalledWith(
      'course-delta',
      expect.objectContaining({ instruction: 'When does class meet?' }),
    );
  });
});
