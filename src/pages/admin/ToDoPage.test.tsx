/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

const mocks = vi.hoisted(() => ({
  courses: [] as unknown[],
  readiness: vi.fn(),
  chunks: vi.fn(),
  seeds: vi.fn(),
  session: vi.fn(),
}));

vi.mock('../../lib/coursesDb', () => ({
  subscribeToCourses: (onData: (courses: unknown[]) => void) => {
    onData(mocks.courses);
    return () => {};
  },
}));
vi.mock('../../lib/adminApi', () => ({ fetchModelReadiness: mocks.readiness, fetchCourseChunks: mocks.chunks }));
vi.mock('../../lib/api', async (original) => ({ ...(await original<object>()), listCourseSeeds: mocks.seeds }));
vi.mock('../../lib/courseModelDb', async (original) => ({ ...(await original<object>()), fetchCourseModel: async () => null }));
vi.mock('../../lib/courseModelRequestDb', async (original) => ({ ...(await original<object>()), fetchCourseModelRequest: async () => null }));
vi.mock('../../lib/trainingRunDb', async (original) => ({ ...(await original<object>()), fetchCourseTrainingRuns: async () => [] }));
vi.mock('../../lib/servingSessionDb', () => ({ fetchCurrentServingSession: mocks.session }));

import { ToDoPage } from './ToDoPage';

const course = (courseId: string, name: string, syllabusStatus = 'indexed') => ({ courseId, metadata: { name, syllabusStatus } });
const waiting = (count: number) => ({ seeds: Array.from({ length: count }, (_, id) => ({ id: `s${id}`, reviewStatus: 'generated' })) });
const service = (ok: boolean, mode = 'vm') => ({ mode, service: { ok, reachable: ok }, base: { ok: true, reachable: true, missing: [] as string[], failing: [] as string[] }, courses: [], problems: [], ok });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.courses = [course('demo-a', 'demo 101'), course('demo-b', 'demo 220', 'not_uploaded')];
  mocks.readiness.mockResolvedValue(service(true));
  mocks.chunks.mockResolvedValue({ chunkCount: 9 });
  mocks.seeds.mockImplementation(async (id: string) => waiting(id === 'demo-a' ? 5 : 0));
});
afterEach(cleanup);

async function open() {
  render(<MemoryRouter><ToDoPage /></MemoryRouter>);
  return screen.findByRole('heading', { level: 1 });
}

it('has one line and one button for each thing, across courses', async () => {
  expect(await open()).toHaveTextContent('Two things need you');
  const [first, second] = screen.getAllByRole('listitem');
  expect(within(first!).getByRole('heading')).toHaveTextContent('5 questions are waiting for approval');
  expect(within(first!).getByRole('link')).toHaveAttribute('href', '/professor/course/demo-a/examples');
  expect(within(second!).getByRole('link', { name: /Upload syllabus/ })).toHaveAttribute('href', '/professor/course/demo-b/syllabus');
  expect(screen.getByText('Everything is running.')).toBeVisible();
});

it('says so when nothing needs anybody', async () => {
  mocks.courses = [course('demo-a', 'demo 101')];
  mocks.seeds.mockResolvedValue(waiting(0));
  expect(await open()).toHaveTextContent('Nothing needs you right now');
  expect(screen.queryByRole('list')).toBeNull();
});

it('puts a server that is down first, and never says everything is running', async () => {
  mocks.readiness.mockResolvedValue(service(false));
  expect(await open()).toHaveTextContent('Three things need you');
  expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('The Fine-Tuned answers are not working in any course');
  expect(screen.queryByText('Everything is running.')).toBeNull();
});

it('notices when the main model service is down or has lost a model', async () => {
  mocks.readiness.mockResolvedValue({ ...service(true), base: { ok: false, reachable: false, missing: [], failing: ['Base', 'RAG', 'Fine-Tuned + RAG'] } });
  expect(await open()).toHaveTextContent('Three things need you');
  const first = screen.getAllByRole('listitem')[0]!;
  expect(first).toHaveTextContent('The Base, RAG and Fine-Tuned + RAG answers are not working in any course');
  expect(first).toHaveTextContent('systemctl status ollama');
  expect(screen.queryByText('Everything is running.')).toBeNull();
  cleanup();
  mocks.readiness.mockResolvedValue({ ...service(true), base: { ok: false, reachable: true, missing: ['llama3.2:3b'], failing: ['Base', 'RAG'] } });
  await open();
  expect(screen.getByText('ollama pull llama3.2:3b')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'The Base and RAG answers are not working in any course' })).toBeVisible();
});

it('names a course it could not check instead of calling it done', async () => {
  mocks.courses = [course('demo-a', 'demo 101')];
  mocks.seeds.mockRejectedValue(new Error('offline'));
  expect(await open()).toHaveTextContent('Not every course could be checked');
  expect(screen.getByText(/DEMO 101 could not be checked/)).toBeVisible();
  expect(screen.queryByText('Everything is running.')).toBeNull();
});

it('mentions the GPU only while the class is on it', async () => {
  await open();
  expect(screen.queryByText(/GPU/)).toBeNull();
  cleanup();
  mocks.readiness.mockResolvedValue(service(true, 'gpu'));
  mocks.session.mockResolvedValue({ expiresAt: '2026-12-25T23:15:00Z' });
  await open();
  expect(screen.getByText(/The class is on the GPU until \d+:15/)).toBeVisible();
});
