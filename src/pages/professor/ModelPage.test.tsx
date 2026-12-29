/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

const mocks = vi.hoisted(() => ({
  admin: true,
  model: vi.fn(),
  request: vi.fn(),
  runs: vi.fn(),
  seeds: vi.fn(),
  health: vi.fn(),
  train: vi.fn(),
  give: vi.fn(),
  ask: vi.fn(),
  check: vi.fn(),
  startCheck: vi.fn(),
  saveQuestions: vi.fn(),
  delivery: vi.fn(),
  retryDelivery: vi.fn(),
  decline: vi.fn(),
}));

vi.mock('../../context/CourseContext', () => ({ useCourseId: () => 'demo-robotics' }));
vi.mock('../../context/SessionContext', () => ({ useSession: () => ({ session: { user: { email: 'prof1@uw.edu' } } }) }));
vi.mock('../../context/session', () => ({ isAdmin: () => mocks.admin }));
vi.mock('../../lib/adminApi', () => ({ fetchFineTunedHealth: mocks.health }));
vi.mock('../../lib/api', async (original) => ({ ...(await original<object>()), listCourseSeeds: mocks.seeds }));
vi.mock('../../lib/courseModelDb', async (original) => ({
  ...(await original<object>()),
  fetchCourseModel: mocks.model,
  activateCourseModelVersion: mocks.give,
}));
vi.mock('../../lib/dbApi', async (original) => ({ ...(await original<object>()), declineModelVersion: mocks.decline }));
vi.mock('../../lib/courseModelRequestDb', async (original) => ({
  ...(await original<object>()),
  fetchCourseModelRequest: mocks.request,
  createCourseModelRequest: mocks.ask,
}));
vi.mock('../../lib/trainingRunDb', async (original) => ({
  ...(await original<object>()),
  fetchCourseTrainingRuns: mocks.runs,
}));
vi.mock('../../lib/courseTraining', async (original) => ({ ...(await original<object>()), trainCourse: mocks.train }));

vi.mock('../../lib/answerCheck', () => ({
  fetchAnswerCheck: mocks.check,
  startAnswerCheck: mocks.startCheck,
  saveCheckQuestions: mocks.saveQuestions,
}));

vi.mock('../../lib/modelDelivery', async (original) => ({
  ...(await original<object>()),
  fetchModelDelivery: mocks.delivery,
  retryModelDelivery: mocks.retryDelivery,
}));

import { TooLongToTrainError } from '../../lib/prepareTrainingData';
import { ModelPage } from './ModelPage';

function version(name: string, deployment: string, createdAt = '2026-12-02T10:00:00Z') {
  return {
    version: name, baseModel: 'b', trainingExampleCount: 55, status: 'ready', deployment, createdAt,
    artifactRef: `demo-robotics/${name}/adapter`, provenance: { approvedExampleCount: 31 },
  };
}
const models = (...all: ReturnType<typeof version>[]) => ({
  currentVersion: all[0]!.version,
  versions: Object.fromEntries(all.map((one) => [one.version, one])),
});
const run = (state: string, over = {}) => ({
  runId: 'run-77', courseId: 'demo-robotics', mode: 'full', state, enqueuedAt: '2026-12-20T10:00:00Z',
  updatedAt: new Date().toISOString(), datasetRef: 'x', approvedExampleCount: 42, trainExamples: 60, validationExamples: 6, attempt: 0, ...over,
});
const questions = (old: number, fresh = 0) => ({
  seeds: Array.from({ length: old + fresh }, (_, index) => ({
    id: `s${index + 1}`, question: `Q${index + 1}`, answer: 'A', reviewStatus: 'approved',
    reviewedAt: index < old ? '2026-12-01T00:00:00Z' : '2026-12-24T00:00:00Z',
  })).reverse(),
});

const checked = (over = {}) => ({
  state: 'ready', waiting: false, problem: null, current: 'v2', new: 'v3', ready: 4, total: 4, maxQuestions: 5,
  questions: ['Is there extra credit?', 'Q1'].map((question) => ({
    question,
    answers: {
      fineTuned: { current: `old ${question}`, new: `new ${question}` },
      fineTunedRag: { current: `old with syllabus ${question}`, new: null },
    },
  })),
  ...over,
});

const arriving = (state: string, over = {}) => ({
  state, version: 'v3', reason: null, waiting: false, canRetry: false, received: 0, total: 0, ...over,
});

async function open() {
  render(<MemoryRouter><ModelPage /></MemoryRouter>);
  await screen.findByRole('heading', { level: 1 });
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const next = () => screen.getByRole('region', { name: 'Next' });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.admin = true;
  mocks.model.mockResolvedValue(models(version('v2', 'online'), version('v1', 'offline', '2026-10-02T10:00:00Z')));
  mocks.request.mockResolvedValue(null);
  mocks.runs.mockResolvedValue([]);
  mocks.seeds.mockResolvedValue(questions(31, 11));
  mocks.health.mockResolvedValue({ status: 'ok', courses: [{ courseId: 'demo-robotics', versions: ['v1', 'v2'] }] });
});
afterEach(cleanup);

describe('an administrator', () => {
  it('trains after one question that says what will happen', async () => {
    await open();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('The class is using version 2 of the course model');
    expect(next()).toHaveTextContent('11 approved questions are new or changed since the last training.');
    press('Train this course');
    expect(next()).toHaveTextContent('Train on all 42 approved questions? 11 of them are new or changed. The class keeps version 2 until you give them the new one.');
    expect(mocks.train).not.toHaveBeenCalled();
    mocks.runs.mockResolvedValue([run('queued')]);
    press('Start training');
    expect(await screen.findByText(/^ssh -t prof1@tillicum.+--once --course demo-robotics'$/)).toBeVisible();
    expect(mocks.train).toHaveBeenCalledWith('demo-robotics', 42);
  });

  it('names the questions that are too long', async () => {
    mocks.train.mockRejectedValue(new TooLongToTrainError(2, ['s4', 's9']));
    await open();
    press('Train this course');
    press('Start training');
    expect(await screen.findByText(/^Questions 4, 9 are too long to train on/)).toHaveAttribute('role', 'alert');
    expect(screen.getByRole('button', { name: 'Train this course' })).toBeEnabled();
  });

  it('gives a trained version to the class only after a yes', async () => {
    mocks.model.mockResolvedValue(models(version('v2', 'online'), version('v3', 'offline')));
    mocks.health.mockResolvedValue({ status: 'ok', courses: [{ courseId: 'demo-robotics', versions: ['v2', 'v3'] }] });
    await open();
    press('Give to class');
    expect(mocks.give).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Give version 3 to the class?' })).getByRole('button', { name: 'Give to class' }));
    await waitFor(() => expect(mocks.give).toHaveBeenCalledWith('demo-robotics', 'v3'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('can keep the version in class, and give the new one after all', async () => {
    mocks.model.mockResolvedValue(models(version('v2', 'online'), version('v3', 'offline')));
    mocks.health.mockResolvedValue({ status: 'ok', courses: [{ courseId: 'demo-robotics', versions: ['v2', 'v3'] }] });
    mocks.seeds.mockResolvedValue(questions(31));
    mocks.decline.mockImplementation(async () => {
      mocks.model.mockResolvedValue(models(version('v2', 'online'), version('v3', 'declined')));
    });
    await open();
    press('Keep version 2');
    expect(await screen.findByText(/^The class keeps version 2\. Version 3 is under Other versions/)).toBeVisible();
    expect(mocks.decline).toHaveBeenCalledWith('demo-robotics', 'v3');
    expect(mocks.give).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Other versions'));
    press('Give to class, version 3');
    expect(screen.getByRole('alertdialog', { name: 'Give version 3 to the class?' })).toBeVisible();
  });

  it('has nothing to keep before the first model', async () => {
    mocks.model.mockResolvedValue(models(version('v1', 'offline')));
    await open();
    expect(screen.getByRole('button', { name: 'Give to class' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /^Keep/ })).toBeNull();
  });

  it('can go back to an older version', async () => {
    await open();
    fireEvent.click(screen.getByText('Other versions'));
    press('Give to class, version 1');
    expect(screen.getByRole('alertdialog', { name: 'Give version 1 to the class?' })).toBeVisible();
  });

  it('offers only to start over when the waiting run can no longer start', async () => {
    mocks.runs.mockResolvedValue([run('queued', { datasetChanged: true })]);
    await open();
    expect(screen.getByRole('button', { name: 'Start over' })).toBeEnabled();
    expect(screen.queryByText(/run_training_queue/)).toBeNull();
  });

  it('says when the class is getting no answers', async () => {
    mocks.health.mockResolvedValue({ status: 'ok', courses: [] });
    await open();
    expect(screen.getByText(/does not have this version loaded/)).toBeVisible();
  });

  it('keeps the error text and numbers under Run details', async () => {
    mocks.runs.mockResolvedValue([run('failed', { jobId: '4411', completion: { outcome: 'failed', receivedAt: '', failureStage: 'training', error: 'CUDA out of memory' } })]);
    await open();
    expect(next()).toHaveTextContent('The last training did not finish.');
    expect(next()).not.toHaveTextContent('CUDA');
    expect(screen.getByText('CUDA out of memory').closest('details')).toHaveTextContent('4411');
  });
});

describe('a trained version on its way to the class server', () => {
  beforeEach(() => {
    mocks.model.mockResolvedValue(models(version('v2', 'online'), version('v3', 'offline')));
  });

  it('needs nothing from anybody while it goes well', async () => {
    mocks.delivery.mockResolvedValue(arriving('receiving', { received: 45, total: 100 }));
    await open();
    expect(await screen.findByText(/^It is on its way here, 45% has arrived/)).toBeVisible();
    expect(screen.getByRole('progressbar', { name: 'Arrived' })).toHaveAttribute('value', '45');
    expect(screen.queryByRole('button', { name: /Copy/ })).toBeNull();
    expect(screen.queryByText('Install it by hand')).toBeNull();
    expect(screen.getByRole('button', { name: 'Give to class' })).toBeDisabled();
  });

  it('says that students go first', async () => {
    mocks.delivery.mockResolvedValue(arriving('received', { waiting: true }));
    await open();
    expect(await screen.findByText(/as soon as the class is quiet, because students go first/)).toBeVisible();
  });

  it('moves on to the answers when it is installed', async () => {
    mocks.check.mockResolvedValue(checked());
    mocks.delivery.mockImplementation(async () => {
      mocks.health.mockResolvedValue({ status: 'ok', courses: [{ courseId: 'demo-robotics', versions: ['v2', 'v3'] }] });
      return arriving('installed', { canRetry: true });
    });
    await open();
    expect(await screen.findByText('new Is there extra credit?')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Give to class' })).toBeEnabled();
  });

  it('says what went wrong, and tries again from the page', async () => {
    mocks.delivery.mockResolvedValue(arriving('failed', { reason: 'install_failed', canRetry: true }));
    await open();
    expect(await screen.findByText('It arrived, but installing it did not work.')).toBeVisible();
    expect(screen.queryByText(/Paste this into Terminal again/)).toBeNull();
    mocks.retryDelivery.mockResolvedValue(arriving('installing'));
    mocks.delivery.mockResolvedValue(arriving('installing'));
    press('Try again');
    expect(await screen.findByText(/^It is being installed/)).toBeVisible();
    expect(mocks.retryDelivery).toHaveBeenCalledWith('demo-robotics');
  });

  it.each([arriving('missing'), arriving('stopped', { received: 1, total: 4 }), arriving('failed', { reason: 'damaged' })])(
    'has it sent again when it did not arrive: $state',
    async (delivery) => {
      mocks.delivery.mockResolvedValue(delivery);
      await open();
      expect(await screen.findByText(/It sends the model without training again/)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Copy the command: send the model' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      fireEvent.click(screen.getByText('Install it by hand'));
      expect(screen.getByText('./scripts/aiswe_finetuned.sh set-mapping demo-robotics v3 demo-robotics-v3')).toBeVisible();
    },
  );
});

describe('checking the answers before giving a version to the class', () => {
  beforeEach(() => {
    mocks.model.mockResolvedValue(models(version('v2', 'online'), version('v3', 'offline')));
    mocks.health.mockResolvedValue({ status: 'ok', courses: [{ courseId: 'demo-robotics', versions: ['v2', 'v3'] }] });
    mocks.check.mockResolvedValue(checked());
    mocks.startCheck.mockResolvedValue(checked());
  });

  it('shows both versions, and says which question is an easy test', async () => {
    await open();
    expect(await screen.findByText('old Is there extra credit?')).toBeVisible();
    expect(screen.getByText('new Is there extra credit?')).toBeVisible();
    expect(screen.getAllByText(/one of the approved questions/)).toHaveLength(1);
    press('Fine-Tuned + RAG');
    expect(screen.getByText('old with syllabus Q1')).toBeVisible();
    expect(screen.getAllByText('No answer')).toHaveLength(2);
    expect(mocks.startCheck).not.toHaveBeenCalled();
  });

  it('asks by itself, and nobody has to wait for it', async () => {
    mocks.check.mockResolvedValue(checked({ state: 'idle', ready: 0 }));
    mocks.startCheck.mockResolvedValue(checked({ state: 'running', waiting: true, ready: 1 }));
    await open();
    expect(await screen.findByText('1 of 4 answers are ready. Waiting until the class is quiet, because students go first.')).toBeVisible();
    expect(mocks.startCheck).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Give to class' })).toBeEnabled();
  });

  it('saves other questions, and keeps what was typed when that fails', async () => {
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'Change the questions' }));
    fireEvent.change(screen.getByLabelText('Question 2'), { target: { value: ' Can I skip standup? ' } });
    mocks.saveQuestions.mockRejectedValueOnce(new Error('offline'));
    press('Save and ask them');
    expect(await screen.findByText(/could not be saved/)).toBeVisible();
    mocks.saveQuestions.mockResolvedValue(checked());
    press('Save and ask them');
    expect(await screen.findByRole('button', { name: 'Change the questions' })).toBeVisible();
    expect(mocks.saveQuestions).toHaveBeenLastCalledWith('demo-robotics', ['Is there extra credit?', 'Can I skip standup?']);
  });

  it('never stands in the way when it does not work', async () => {
    mocks.check.mockRejectedValueOnce(new Error('offline'));
    await open();
    expect(await screen.findByText(/You can still give this version to the class/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Give to class' })).toBeEnabled();
    press('Try again');
    expect(await screen.findByText('new Q1')).toBeVisible();
  });

  it('is not there before the class server has the version', async () => {
    mocks.health.mockResolvedValue({ status: 'ok', courses: [{ courseId: 'demo-robotics', versions: ['v2'] }] });
    await open();
    expect(screen.getByText('Check the answers')).toBeVisible();
    expect(mocks.check).not.toHaveBeenCalled();
  });
});

describe('a professor', () => {
  beforeEach(() => {
    mocks.admin = false;
  });

  it('asks for training, and then has nothing left to do', async () => {
    await open();
    mocks.request.mockResolvedValue({ courseId: 'demo-robotics', status: 'requested', requestedAt: '2026-12-25T10:00:00Z', updatedAt: '', approvedExampleCount: 42 });
    press('Ask for training');
    expect(await screen.findByText(/^You asked for training/)).toBeVisible();
    expect(mocks.ask).toHaveBeenCalledWith('demo-robotics', 42);
    expect(within(next()).queryByRole('button')).toBeNull();
  });

  it('never reads or sees what only administrators can', async () => {
    mocks.model.mockResolvedValue(models(version('v2', 'online'), version('v3', 'offline')));
    await open();
    expect(next()).toHaveTextContent('It is trained. The class keeps version 2 until an admin gives them the new one.');
    expect(mocks.runs).not.toHaveBeenCalled();
    expect(mocks.health).not.toHaveBeenCalled();
    expect(screen.queryByText('Run details')).toBeNull();
    expect(screen.queryByRole('button', { name: /Give to class/ })).toBeNull();
  });

  it('is sent to the questions while there are too few', async () => {
    mocks.model.mockResolvedValue(null);
    mocks.seeds.mockResolvedValue(questions(12));
    await open();
    expect(next()).toHaveTextContent('Training needs 30 approved questions. This course has 12, so 18 more to go.');
    expect(screen.getByRole('link', { name: 'Review questions' })).toHaveAttribute('href', '/professor/course/demo-robotics/examples');
  });
});

it('offers another try when nothing could be read', async () => {
  mocks.model.mockRejectedValueOnce(new Error('offline'));
  render(<MemoryRouter><ModelPage /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: /try again/i }));
  expect(await screen.findByRole('heading', { level: 1, name: /version\s2/ })).toBeVisible();
});
