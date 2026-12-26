/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { eightyOfOneTwenty, preparation, question } from '../../test/preparationFixtures';

const http = vi.hoisted(() => ({ getJson: vi.fn(), requestJson: vi.fn(), sendJson: vi.fn(), postJson: vi.fn() }));
vi.mock('../../lib/httpClient', async (original) => ({
  ...(await original<typeof import('../../lib/httpClient')>()),
  ...http,
}));
vi.mock('../../context/CourseContext', () => ({ useCourseId: () => 'demo' }));
vi.mock('../../context/SessionContext', () => ({ useSession: () => ({ session: { user: { role: 'professor' }, participants: [] } }) }));
vi.mock('../../hooks/useCourseMetadata', () => ({
  useCourseMetadata: () => ({ state: { status: 'ready' }, metadata: { name: 'DEMO 1', syllabusStatus: 'indexed' }, retry: vi.fn() }),
}));

import { LIVE_MS } from '../../hooks/useClassCode';
import { ApiError } from '../../lib/httpClient';
import { ClassPage } from './ClassPage';

const invite = (over: object = {}) => ({
  invitationId: 'i1', courseId: 'demo', code: 'ABC123', status: 'active', createdAt: '2026-12-01T00:00:00Z', useCount: 0, participantCount: 0, ...over,
});
const server = { invites: [] as object[] | Error, status: preparation(), model: {} as object | Error, ratings: 0 };

const approved = (count: number, selected = 0) =>
  Array.from({ length: count }, (_, index) =>
    question(`q${index}`, `Question ${index}?`, {
      reviewStatus: 'approved',
      selected: index < selected,
      answers: index < selected ? { base: 'missing', rag: 'missing', fineTuned: 'missing', fineTunedRag: 'missing' } : null,
    }),
  );
const NONE = { ...preparation().counts, selectedQuestions: 0, expectedAnswers: 0, missingAnswers: 0, preparableAnswers: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  server.invites = [invite({ participantCount: 4 }), invite({ invitationId: 'i0', code: 'OLD999', status: 'revoked', participantCount: 9 })];
  server.status = eightyOfOneTwenty();
  server.model = { courseId: 'demo', version: 'v1', answering: true };
  server.ratings = 7;
  http.getJson.mockImplementation(async (path: string) => {
    const answer = path.endsWith('/student-invites')
      ? server.invites instanceof Error ? server.invites : { invites: server.invites }
      : path.endsWith('/model-check') ? server.model
      : server.status;
    if (answer instanceof Error) {
      throw answer;
    }
    return answer;
  });
  http.requestJson.mockImplementation(async () => ({ evaluations: server.ratings }));
  http.sendJson.mockImplementation(async () => server.status);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const show = () => render(<MemoryRouter><ClassPage /></MemoryRouter>);
const sent = () => http.sendJson.mock.calls.map(([method, path, body]) => [method, path, body]);

describe('ClassPage: is the class ready', () => {
  it('says what is left to do', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'One thing to do before class' })).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Ready for class' })).getByText('The answers to 20 of 30 chosen questions are cached')).toBeInTheDocument();
  });

  it('does not call a course ready when something could not be read', async () => {
    server.status = eightyOfOneTwenty({ counts: { ...eightyOfOneTwenty().counts, fullyPreparedQuestions: 30 } });
    server.model = new ApiError('down', 503);
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Not everything could be checked' })).toBeInTheDocument();
  });

  it('counts everybody who joined, with earlier codes too, and keeps up during class', async () => {
    vi.useFakeTimers();
    show();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText('joined', { exact: false, selector: '.live' })).toHaveTextContent('13 joined, 7 ratings in');
    server.invites = [invite({ participantCount: 5 })];
    server.ratings = 8;
    await act(() => vi.advanceTimersByTimeAsync(LIVE_MS));
    expect(screen.getByText('joined', { exact: false, selector: '.live' })).toHaveTextContent('5 joined, 8 ratings in');
    // A dropped connection does not take the code off the screen.
    server.invites = new ApiError('down', 503);
    await act(() => vi.advanceTimersByTimeAsync(LIVE_MS));
    expect(screen.getByText('ABC123')).toBeInTheDocument();
  });
});

describe('ClassPage: how students join', () => {
  it('shows the address and the code, and copies the link', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', Object.assign(Object.create(window.navigator), { clipboard: { writeText } }));
    show();
    expect(await screen.findByText('ABC123')).toBeInTheDocument();
    expect(screen.queryByText('OLD999')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/join/ABC123`);
    vi.unstubAllGlobals();
  });

  it('creates the first code with one press', async () => {
    server.invites = [];
    http.postJson.mockImplementation(async () => (server.invites = [invite({ code: 'NEW111' })])[0]);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Create class code' }));
    expect(await screen.findByText('NEW111')).toBeInTheDocument();
  });

  it('asks before a code stops working, and replaces it in one request', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make a new code' }));
    expect(http.postJson).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Make a new code' }));
    await waitFor(() => expect(http.postJson).toHaveBeenCalledWith('/courses/demo/student-invites', { replaceExisting: true }, expect.any(String)));

    fireEvent.click(screen.getByRole('button', { name: 'Turn this code off' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Turn it off' }));
    await waitFor(() => expect(sent()).toContainEqual(['POST', '/courses/demo/student-invites/i1/revoke', undefined]));
  });

  it('keeps the code on screen and says so when a change fails', async () => {
    http.postJson.mockRejectedValue(new ApiError('Could not create a class code.', 503));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make a new code' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Make a new code' }));
    expect(await screen.findByText('Could not create a class code.')).toBeInTheDocument();
    expect(screen.getByText('ABC123')).toBeInTheDocument();
  });
});

describe('ClassPage: answers before class', () => {
  const line = (name: string) => screen.getByText(name).closest('li')!;

  it('ticks nothing by itself, and offers the newest fifty with one press', async () => {
    server.status = preparation({ questions: approved(60), counts: NONE, canStart: false, startBlockedReason: 'nothing_selected' });
    show();
    const button = await screen.findByRole('button', { name: 'Cache the 50 newest questions' });
    expect(screen.queryAllByRole('checkbox', { checked: true })).toEqual([]);
    expect(sent()).toEqual([]);
    fireEvent.click(button);
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[0]).toEqual(['PUT', '/courses/demo/classroom-preparation/questions', { seedIds: approved(50).map((q) => q.seedId) }]);
    expect(sent()[1]).toEqual(['POST', '/courses/demo/classroom-preparation/start', undefined]);
  });

  it('selects and clears what is not cached, and never touches what is', async () => {
    server.status = preparation({ questions: [question('done', 'Done?', { reviewStatus: 'approved', selected: true }), ...approved(3, 1)] });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 3' }));
    await waitFor(() => expect(sent()[0]?.[2]).toEqual({ seedIds: ['done', 'q0', 'q1', 'q2'] }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(sent()[1]?.[2]).toEqual({ seedIds: ['done'] }));
  });

  it('selects only what the search shows', async () => {
    server.status = preparation({ questions: [...approved(3, 1), question('x', 'Late work?', { reviewStatus: 'approved' })] });
    show();
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'late' } });
    fireEvent.click(screen.getByRole('button', { name: 'Select these 1' }));
    await waitFor(() => expect(sent()[0]?.[2]).toEqual({ seedIds: ['q0', 'x'] }));
  });

  it('keeps a cached question apart, in use or not, and out of what is next', async () => {
    server.status = preparation({
      questions: [
        question('on', 'In use?', { reviewStatus: 'approved', selected: true }),
        question('off', 'Put aside?', { reviewStatus: 'approved', cached: true }),
        ...approved(1),
      ],
    });
    show();
    const cached = within(await screen.findByRole('region', { name: 'Already cached' }));
    expect(cached.getAllByRole('listitem')).toHaveLength(2);
    expect(cached.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Cache the newest question' })).toBeInTheDocument();
    expect(line('Put aside?')).toHaveTextContent('Saved, but not used');
    fireEvent.click(within(line('Put aside?')).getByRole('button', { name: 'Use again' }));
    await waitFor(() => expect(sent()[0]?.[2]).toEqual({ seedIds: ['on', 'off'] }));
  });

  it('closes the cached list and still says how many there are', async () => {
    server.status = preparation({ questions: [question('on', 'In use?', { reviewStatus: 'approved', selected: true })] });
    show();
    const list = within(await screen.findByRole('region', { name: 'Already cached' })).getByRole('group') as HTMLDetailsElement;
    expect(list.open).toBe(true);
    fireEvent.click(screen.getByText('Already cached'));
    expect(list.open).toBe(false);
    expect(screen.getByText('1 question')).toBeInTheDocument();
  });

  it('takes a cached question out of use only by its own button', async () => {
    server.status = preparation({ questions: [question('on', 'In use?', { reviewStatus: 'approved', selected: true })] });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Stop using' }));
    await waitFor(() => expect(sent()[0]?.[2]).toEqual({ seedIds: [] }));
  });

  it('does not call answers missing that are only put aside', async () => {
    server.status = preparation({ questions: [question('off', 'Put aside?', { reviewStatus: 'approved', cached: true })], counts: NONE });
    show();
    expect(await screen.findByText('No cached answers are in use.')).toBeInTheDocument();
    expect(screen.getByText('No cached answers are in use')).toBeInTheDocument();
  });

  it('says that a run was stopped, and how much is cached', async () => {
    server.status = eightyOfOneTwenty({ state: 'stopped' });
    show();
    expect(await screen.findByText('Stopped. The answers to 20 of 30 questions are cached.')).toBeInTheDocument();
  });

  it('offers only Stop while answers are being cached', async () => {
    server.status = eightyOfOneTwenty({ state: 'preparing', running: true, canStart: false });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(screen.queryByRole('button', { name: /^Cache/ })).toBeNull();
    expect(screen.getByText('80 of 120 answers cached')).toBeInTheDocument();
    await waitFor(() => expect(sent()).toEqual([['POST', '/courses/demo/classroom-preparation/stop', undefined]]));
  });

  it('shows the server’s own sentence when a start is refused', async () => {
    http.sendJson.mockRejectedValue(new ApiError('Another course is being cached.', 409));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Cache 2 questions' }));
    expect(await screen.findByText('Another course is being cached.')).toBeInTheDocument();
  });

  it('sends a course with nothing approved to its questions', async () => {
    server.status = preparation({ questions: [question('a', 'New one?')], counts: NONE, canStart: false });
    show();
    expect(await screen.findByRole('link', { name: 'Open Questions' })).toHaveAttribute('href', '/professor/course/demo/examples');
  });
});
