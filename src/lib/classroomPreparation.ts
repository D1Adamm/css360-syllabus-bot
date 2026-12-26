import { getJson, sendJson } from './httpClient';

/**
 * Classroom preparation for one course: which existing course questions staff
 * selected, how many of their answers are prepared, and the run that prepares
 * them. One set of calls for professors and administrators alike; the backend
 * scopes every one to the course in the path and to course staff.
 *
 * The backend decides everything that matters here (what is ready, what may be
 * started, what to say about it). This module names the shapes and picks which
 * questions to offer.
 */

export type ApproachKey = 'base' | 'rag' | 'fineTuned' | 'fineTunedRag';

export type PreparationState =
  | 'not_started'
  | 'preparing'
  | 'stopping'
  | 'ready'
  | 'partially_ready'
  | 'stopped'
  | 'failed';

export type AnswerState = 'ready' | 'missing' | 'outdated' | 'unavailable' | 'not_expected';

export interface PreparationQuestion {
  seedId: string;
  question: string;
  origin: string;
  /** prototype | ai_generated | authored | user */
  source: string;
  sourceLabel: string;
  reviewStatus: string;
  category?: string | null;
  selected: boolean;
  eligible: boolean;
  ineligibleReason: string | null;
  /** One state per approach; null when the question is not being prepared. */
  answers: Record<ApproachKey, AnswerState> | null;
  /** All its answers are saved and up to date. Students get them only while it is `selected`. */
  cached: boolean;
}

export interface PreparationCounts {
  selectedQuestions: number;
  expectedAnswers: number;
  readyAnswers: number;
  missingAnswers: number;
  outdatedAnswers: number;
  unavailableAnswers: number;
  fullyPreparedQuestions: number;
  preparableAnswers: number;
}

export interface PreparationCondition {
  label: string;
  expected: boolean;
  available: boolean;
  reason: string | null;
}

export interface PreparationStatus {
  courseId: string;
  /** False while classroom answers are switched off on the server. */
  enabled: boolean;
  state: PreparationState;
  running: boolean;
  stopping: boolean;
  /** "quiet" (students are using the site) or "starter" while a run holds off. */
  waiting: string | null;
  current: { seedId: string; condition: ApproachKey } | null;
  canStart: boolean;
  startBlockedReason: string | null;
  counts: PreparationCounts;
  conditions: Record<ApproachKey, PreparationCondition>;
  /** The one sentence that says where things stand, in plain words. */
  message: string;
  notices: string[];
  lastRun: {
    state: string;
    startedAt: string | null;
    finishedAt: string | null;
    reason: string | null;
    generated: number;
    failed: number;
  } | null;
  questions: PreparationQuestion[];
}

const UNREACHABLE = 'The service could not be reached.';

function path(courseId: string, suffix = ''): string {
  return `/courses/${courseId}/classroom-preparation${suffix}`;
}

export function fetchPreparationStatus(courseId: string): Promise<PreparationStatus> {
  return getJson<PreparationStatus>(
    path(courseId),
    'Classroom answers could not be loaded for this course.',
    UNREACHABLE,
  );
}

export function savePreparationSelection(
  courseId: string,
  seedIds: string[],
): Promise<PreparationStatus> {
  return sendJson<PreparationStatus>(
    'PUT',
    path(courseId, '/questions'),
    { seedIds },
    'Your question selection could not be saved.',
    UNREACHABLE,
  );
}

export function startPreparation(courseId: string): Promise<PreparationStatus> {
  return sendJson<PreparationStatus>(
    'POST',
    path(courseId, '/start'),
    undefined,
    'Caching could not be started.',
    UNREACHABLE,
  );
}

export function stopPreparation(courseId: string): Promise<PreparationStatus> {
  return sendJson<PreparationStatus>(
    'POST',
    path(courseId, '/stop'),
    undefined,
    'Caching could not be stopped.',
    UNREACHABLE,
  );
}

// --------------------------------------------------------------------------- //
// What the pages say about a status
// --------------------------------------------------------------------------- //

/** How many questions are chosen for a course that has none chosen yet. */
export const SUGGESTED_QUESTIONS = 50;

/** Behaviour examples (off-topic and refusal questions) are not for class. */
const forClass = (question: PreparationQuestion) =>
  question.eligible && question.reviewStatus === 'approved' && question.source !== 'authored';

/** The newest approved questions that are neither chosen nor cached yet, up to what still fits. */
export function suggestedQuestions({ questions }: PreparationStatus): PreparationQuestion[] {
  const chosen = questions.filter((question) => question.selected).length;
  // The server lists them newest first.
  return questions
    .filter((question) => !question.selected && !question.cached && forClass(question))
    .slice(0, Math.max(0, SUGGESTED_QUESTIONS - chosen));
}

/** The questions offered when choosing by hand. A chosen one always stays in the list. */
export function choosableQuestions({ questions }: PreparationStatus, search = ''): PreparationQuestion[] {
  const needle = search.trim().toLowerCase();
  return questions.filter(
    (question) =>
      (question.selected || (question.eligible && question.source !== 'authored')) &&
      question.question.toLowerCase().includes(needle),
  );
}

/** What to say when no cached answer is in use: nothing was written, or it was all put aside. */
export function nothingCached({ questions }: PreparationStatus): string {
  return questions.some((question) => question.cached) ? 'No cached answers are in use' : 'No answers are cached yet';
}

/** Where one chosen question stands, in a few words. */
export function answersLine(question: PreparationQuestion): string {
  if (!question.eligible) {
    return 'No longer approved, so it is skipped';
  }
  const states = Object.values(question.answers ?? {}).filter((state) => state !== 'not_expected');
  const ready = states.filter((state) => state === 'ready').length;
  if (states.length === 0 || ready === 0) {
    return 'Not cached yet';
  }
  return ready === states.length ? 'Cached' : `${ready} of ${states.length} answers cached`;
}

/** The mark on the version students get, for one course's staff. */
export interface ModelCheck {
  courseId: string;
  /** The version the class was given, or null. */
  version: string | null;
  /** Whether it can answer now. Null when there is no version. */
  answering: boolean | null;
}

export function fetchModelCheck(courseId: string): Promise<ModelCheck> {
  return getJson<ModelCheck>(`/courses/${courseId}/model-check`, 'The course model could not be checked.', UNREACHABLE);
}

/**
 * Approved questions of this course whose four answers are all prepared, so
 * they answer at once. Any signed-in member of the course may ask. Never
 * throws: an empty list just means nothing is offered.
 */
export async function fetchInstantQuestions(courseId: string): Promise<string[]> {
  try {
    const result = await getJson<{ questions?: unknown }>(
      `/courses/${courseId}/instant-questions`,
      'Instant questions could not be loaded.',
      UNREACHABLE,
    );
    return Array.isArray(result.questions)
      ? result.questions.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      : [];
  } catch {
    return [];
  }
}

export interface SeedImportResult {
  inserted: number;
  skipped: number;
  failed: number;
  approvedCourseSeeds: number;
}

/**
 * Upload a JSON file of `{question, answer}` pairs. They are stored approved:
 * the questions are prepared for class automatically, the answers are only
 * training data.
 */
export function importSeedFile(courseId: string, fileText: string): Promise<SeedImportResult> {
  return sendJson<SeedImportResult>(
    'POST',
    `/courses/${courseId}/seeds/import`,
    { fileText },
    'The file could not be imported.',
    UNREACHABLE,
  );
}
