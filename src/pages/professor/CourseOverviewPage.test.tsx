/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { eightyOfOneTwenty } from '../../test/preparationFixtures';

const course = vi.hoisted(() => ({ metadata: null as object | null, state: 'ready', retry: vi.fn() }));
const training = vi.hoisted(() => ({ state: null as unknown }));
const code = vi.hoisted(() => ({ state: null as unknown }));
const classroom = vi.hoisted(() => ({ state: null as unknown }));

vi.mock('../../context/CourseContext', () => ({ useCourseId: () => 'demo' }));
vi.mock('../../context/SessionContext', () => ({ useSession: () => ({ session: { user: { role: 'professor' }, participants: [] } }) }));
vi.mock('../../hooks/useCourseMetadata', () => ({
  useCourseMetadata: () => ({ state: { status: course.state }, metadata: course.metadata, retry: course.retry }),
}));
vi.mock('../../hooks/useCourseTraining', () => ({ useCourseTraining: () => training }));
vi.mock('../../hooks/useClassCode', () => ({ useClassCode: () => code }));
vi.mock('../../hooks/useClassroomPreparation', () => ({ useClassroomPreparation: () => classroom }));

import { CourseOverviewPage } from './CourseOverviewPage';

const seed = (id: string, reviewStatus: string) => ({ id, reviewStatus, createdAt: '2026-12-01T00:00:00Z' });

function show() {
  render(
    <MemoryRouter>
      <CourseOverviewPage />
    </MemoryRouter>,
  );
}
const row = (label: string) =>
  within(screen.getByRole('list', { name: 'Parts of DEMO 1' })).getByRole('link', { name: new RegExp(`^${label}`) });

beforeEach(() => {
  course.state = 'ready';
  course.metadata = { name: 'DEMO 1', syllabusStatus: 'indexed', syllabusFileName: 's.pdf', chunkCount: 9 };
  training.state = {
    status: 'ready',
    facts: { registry: null, request: null, runs: [], servable: null, questions: [seed('a', 'approved'), seed('b', 'generated')] },
  };
  code.state = { status: 'ready', active: { code: 'ABC123' }, joined: 3, ratings: 1 };
  classroom.state = { status: 'ready', preparation: eightyOfOneTwenty() };
});
afterEach(cleanup);

describe('CourseOverviewPage', () => {
  it('opens on the one next step, with a button that goes there', () => {
    show();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('1 question is waiting for approval');
    expect(screen.getByRole('link', { name: /^Review question/ })).toHaveAttribute('href', '/professor/course/demo/examples');
  });

  it('has a line for each part of the course that opens its page', () => {
    show();
    for (const [label, line, page] of [
      ['Questions', '1 approved, 1 waiting', 'examples'],
      ['Model', 'No model yet', 'model'],
      ['Class', '3 students joined, 20 questions prepared', 'invite'],
      ['Results', '1 rating from students', 'results'],
      ['Syllabus', 'The answers come from s.pdf', 'syllabus'],
    ] as const) {
      expect(row(label)).toHaveTextContent(line);
      expect(row(label)).toHaveAttribute('href', `/professor/course/demo/${page}`);
    }
  });

  it('says what could not be checked instead of showing zeroes', () => {
    training.state = { status: 'error' };
    code.state = { status: 'error' };
    show();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('DEMO 1');
    for (const label of ['Questions', 'Model', 'Class', 'Results']) {
      expect(row(label)).toHaveTextContent('Could not be checked just now');
    }
  });

  it('waits for everything before saying what is next', () => {
    training.state = { status: 'loading' };
    show();
    expect(screen.getByRole('status')).toHaveTextContent('Opening the course…');
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('offers another try when the course cannot be read', () => {
    course.metadata = null;
    course.state = 'unavailable';
    show();
    screen.getByRole('button', { name: 'Try again' }).click();
    expect(course.retry).toHaveBeenCalled();
  });
});
