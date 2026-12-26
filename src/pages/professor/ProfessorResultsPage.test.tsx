/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import type { EvaluationRecord } from '../../types';

const mocks = vi.hoisted(() => ({ fetchEvaluations: vi.fn(), fetchCourseModel: vi.fn(), download: vi.fn() }));
vi.mock('../../lib/evaluationsDb', () => ({ fetchEvaluations: mocks.fetchEvaluations }));
vi.mock('../../lib/courseModelDb', async (original) => ({
  ...(await original<typeof import('../../lib/courseModelDb')>()),
  fetchCourseModel: mocks.fetchCourseModel,
}));
vi.mock('../../utils/exportData', () => ({ downloadFile: mocks.download }));
vi.mock('../../context/CourseContext', () => ({ useCourseId: () => 'demo' }));
vi.mock('../../hooks/useCourseMetadata', () => ({ useCourseMetadata: () => ({ metadata: { name: 'DEMO 1' } }) }));

import { ProfessorResultsPage } from './ProfessorResultsPage';

const answer = (text: string, modelVersion: string | null = null) => ({ text, error: null, sources: [], model: 'llama', modelVersion, engine: 'local' });
let id = 0;
const rating = (version: string | null, over: Partial<EvaluationRecord> = {}): EvaluationRecord => ({
  id: `r${++id}`, comparisonId: `q${id}`, questionText: 'When is the exam?', mostAccurate: 'rag', preferredModel: 'rag',
  hallucinationFlags: [], createdAt: '2026-12-01T00:00:00Z',
  responses: { base: answer('General'), rag: answer('From the syllabus'), fineTuned: answer('Trained', version), fineTunedRag: answer('Both', version) },
  ...over,
});
const inClass = (version: string) => ({
  currentVersion: version,
  versions: { [version]: { version, baseModel: 'b', trainingExampleCount: 30, status: 'ready', deployment: 'online', artifactRef: 'a', createdAt: '2026-12-10T00:00:00Z' } },
});
async function show(ratings: EvaluationRecord[]) {
  mocks.fetchEvaluations.mockResolvedValue(ratings);
  render(<MemoryRouter><ProfessorResultsPage /></MemoryRouter>);
  return screen.findByRole('heading', { level: 1 });
}
const chart = (name: string) => screen.getByRole('heading', { name }).closest('section')!;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchCourseModel.mockResolvedValue(inClass('v2'));
});
afterEach(cleanup);

describe('ProfessorResultsPage', () => {
  it('opens on the ratings of the model the class has now', async () => {
    expect(await show([rating('v2'), rating('v1', { preferredModel: 'base' }), rating('v1', { preferredModel: 'base' }), rating(null)])).toHaveTextContent('The first student preferred RAG');
    const pick = screen.getByRole('group', { name: 'Which version of the course model' });
    expect(within(pick).getAllByRole('button').map((one) => one.textContent)).toEqual(['Version 2 (1)', 'Version 1 (2)', 'No version saved (1)']);
    fireEvent.click(within(pick).getByRole('button', { name: /Version 1/ }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Students preferred Base');
    expect(within(chart('Prefer overall')).getByText('Base').closest('li')).toHaveTextContent('2 of 2');
  });

  it('says so when nobody has rated the newest model yet', async () => {
    await show([rating('v1')]);
    expect(screen.getByText('Nobody has rated version 2 yet, the one the class has now.')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /Which version/ })).toBeNull();
  });

  it('still opens when the model could not be read', async () => {
    mocks.fetchCourseModel.mockRejectedValue(new Error('down'));
    expect(await show([rating('v1'), rating('v1')])).toHaveTextContent('Students preferred RAG');
  });

  it('charts what was reported or asked, and leaves out what was not', async () => {
    await show([rating('v2')]);
    expect(screen.queryByRole('heading', { name: 'Says something not in the syllabus' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Closest to the syllabus' })).toBeNull();
    cleanup();
    await show([rating('v2', { hallucinationFlags: ['base'], bestGrounded: 'rag' }), rating('v2')]);
    expect(within(chart('Says something not in the syllabus')).getByText('Base').closest('li')).toHaveTextContent('1 of 2');
    expect(chart('Closest to the syllabus')).toHaveTextContent('Asked in 1 older rating only.');
  });

  it('opens a question to the four answers students saw', async () => {
    await show([rating('v2', { hallucinationFlags: ['base'] }), rating('v2')]);
    expect(screen.queryByText('From the syllabus')).toBeNull();
    const details = screen.getByText('When is the exam?').closest('details')!;
    expect(details).toHaveTextContent('2 ratings, preferred RAG. Not in the syllabus: Base');
    details.open = true;
    fireEvent(details, new Event('toggle'));
    const rag = (await screen.findByText('From the syllabus')).closest('article')!;
    expect(rag).toHaveTextContent('Preferred by 2');
    expect(screen.getByText('General').closest('article')).toHaveTextContent('1 said not in the syllabus');
  });

  it('shows five comments, then all of them, then five again', async () => {
    await show(Array.from({ length: 7 }, (_, index) => rating('v2', { comment: `Comment ${index}` })));
    expect(screen.getAllByText(/^Comment \d$/)).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 7 comments' }));
    expect(screen.getAllByText(/^Comment \d$/)).toHaveLength(7);
    expect(screen.getByRole('button', { name: 'Show fewer' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(screen.getAllByText(/^Comment \d$/)).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Show all 7 comments' })).toHaveFocus();
  });

  it('downloads every rating, whichever version is on screen', async () => {
    await show([rating('v2'), rating('v1'), rating(null)]);
    fireEvent.click(screen.getByRole('button', { name: 'Download as spreadsheet' }));
    const [text, name] = mocks.download.mock.calls[0]!;
    expect(name).toBe('DEMO 1 ratings.csv');
    expect(text.trim().split('\r\n')).toHaveLength(4);
  });

  it('leads to the class code when there is nothing yet', async () => {
    expect(await show([])).toHaveTextContent('No ratings yet');
    expect(screen.getByRole('link', { name: 'Show the class code' })).toHaveAttribute('href', '/professor/course/demo/invite');
  });

  it('never shows a failed load as "no ratings"', async () => {
    mocks.fetchEvaluations.mockRejectedValueOnce(new Error('down')).mockResolvedValue([rating('v2')]);
    render(<MemoryRouter><ProfessorResultsPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('The first student preferred RAG');
  });
});
