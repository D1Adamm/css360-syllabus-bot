import { beforeEach, describe, expect, it, vi } from 'vitest';

const http = vi.hoisted(() => ({
  getJson: vi.fn(),
  sendJson: vi.fn(),
}));

vi.mock('./httpClient', () => http);

import {
  fetchPreparationStatus,
  answersLine,
  choosableQuestions,
  savePreparationSelection,
  startPreparation,
  stopPreparation,
  suggestedQuestions,
} from './classroomPreparation';
import { preparation, question } from '../test/preparationFixtures';

const COURSE = 'css-360-winter-2026-a7rp';

describe('classroom preparation requests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    http.getJson.mockResolvedValue(preparation());
    http.sendJson.mockResolvedValue(preparation());
  });

  it('uses the course-scoped paths, relative to the API base', async () => {
    await fetchPreparationStatus(COURSE);
    await savePreparationSelection(COURSE, ['s1', 's2']);
    await startPreparation(COURSE);
    await stopPreparation(COURSE);

    expect(http.getJson.mock.calls[0][0]).toBe(`/courses/${COURSE}/classroom-preparation`);
    expect(http.sendJson.mock.calls.map((call) => [call[0], call[1], call[2]])).toEqual([
      ['PUT', `/courses/${COURSE}/classroom-preparation/questions`, { seedIds: ['s1', 's2'] }],
      ['POST', `/courses/${COURSE}/classroom-preparation/start`, undefined],
      ['POST', `/courses/${COURSE}/classroom-preparation/stop`, undefined],
    ]);
  });
});

describe('which questions to offer', () => {
  const approved = (count: number, selected = 0) =>
    preparation({
      questions: Array.from({ length: count }, (_, index) =>
        question(`q${index}`, `Question ${index}`, { reviewStatus: 'approved', selected: index < selected }),
      ),
    });

  it('suggests the newest fifty approved questions, counting the ones already chosen', () => {
    expect(suggestedQuestions(approved(60)).map((q) => q.seedId)).toEqual(
      Array.from({ length: 50 }, (_, index) => `q${index}`),
    );
    expect(suggestedQuestions(approved(60, 48)).map((q) => q.seedId)).toEqual(['q48', 'q49']);
    expect(suggestedQuestions(approved(60, 55))).toEqual([]);
  });

  it('never suggests unapproved questions or behaviour examples', () => {
    const status = preparation({
      questions: [
        question('new', 'Not looked at yet'),
        question('off-topic', 'What is the weather?', { source: 'authored', reviewStatus: 'approved' }),
        question('good', 'When is the exam?', { reviewStatus: 'approved' }),
      ],
    });
    expect(suggestedQuestions(status).map((q) => q.seedId)).toEqual(['good']);
    expect(choosableQuestions(status).map((q) => q.seedId)).toEqual(['new', 'good']);
  });

  it('keeps a chosen question in the list whatever it is, so it can be taken out', () => {
    const status = preparation({
      questions: [
        question('off-topic', 'What is the weather?', { source: 'authored', selected: true }),
        question('gone', 'Rejected since', { selected: true, eligible: false }),
        question('no', 'Rejected', { eligible: false }),
      ],
    });
    expect(choosableQuestions(status).map((q) => q.seedId)).toEqual(['off-topic', 'gone']);
    expect(choosableQuestions(status, '  WEATHER ').map((q) => q.seedId)).toEqual(['off-topic']);
  });

  it('does not suggest a question whose answers are saved already', () => {
    const saved = question('saved', 'Saved?', { reviewStatus: 'approved', cached: true });
    expect(suggestedQuestions(preparation({ questions: [saved] }))).toEqual([]);
  });

  it('says where a chosen question stands', () => {
    const answers = (rag: 'ready' | 'missing', fineTuned: 'ready' | 'not_expected') =>
      question('q', 'Q', { selected: true, answers: { base: 'ready', rag, fineTuned, fineTunedRag: fineTuned } });
    expect(answersLine(answers('ready', 'ready'))).toBe('Cached');
    expect(answersLine(answers('missing', 'ready'))).toBe('3 of 4 answers cached');
    // A course without a model has two answers, and those can be complete.
    expect(answersLine(answers('ready', 'not_expected'))).toBe('Cached');
    expect(answersLine(question('q', 'Q', { selected: true, eligible: false }))).toMatch(/skipped/);
  });
});
