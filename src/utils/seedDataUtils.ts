import type { SeedDifficulty, SeedExample, SeedOrigin, SeedValidationInfo } from '../types';

const VALID_DIFFICULTIES: readonly SeedDifficulty[] = ['Easy', 'Medium', 'Hard'];
const VALID_ORIGINS: readonly SeedOrigin[] = ['prototype', 'user', 'ai_generated'];

export function normalizeQuestion(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^\w\s]/g, '')
    .replace(/\s+/g, ' ');
}

export function isMeaningfulText(value: string): boolean {
  const lettersOrDigits = value.replace(/[^a-zA-Z0-9]/g, '');
  return lettersOrDigits.length >= 3;
}

export function generateUserSeedId(): string {
  const timestamp = Date.now();
  const random = Math.random().toString(36).slice(2, 8);
  return `user-seed-${timestamp}-${random}`;
}

export function isDuplicateQuestion(
  question: string,
  existingSeeds: SeedExample[],
): boolean {
  const normalized = normalizeQuestion(question);
  return existingSeeds.some(
    (seed) => normalizeQuestion(seed.instruction) === normalized,
  );
}

function isSeedDifficulty(value: unknown): value is SeedDifficulty {
  return typeof value === 'string' && VALID_DIFFICULTIES.includes(value as SeedDifficulty);
}

function isSeedOrigin(value: unknown): value is SeedOrigin {
  return typeof value === 'string' && VALID_ORIGINS.includes(value as SeedOrigin);
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function readFiniteScore(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  if (value < 0 || value > 1) {
    return null;
  }
  return value;
}

function parseUnsupportedClaims(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const claims = value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item) => item.length > 0);
  return claims;
}

function parseValidationComponents(
  value: unknown,
): SeedValidationInfo['components'] | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const grounded = readFiniteScore(record.grounded);
  const correct = readFiniteScore(record.correct);
  const clear = readFiniteScore(record.clear);
  const useful = readFiniteScore(record.useful);
  const naturalStudentWording = readFiniteScore(record.naturalStudentWording);
  const categoryCorrect = readFiniteScore(record.categoryCorrect);
  const notTrivialOrTemporary = readFiniteScore(record.notTrivialOrTemporary);
  if (
    grounded === null ||
    correct === null ||
    clear === null ||
    useful === null ||
    naturalStudentWording === null ||
    categoryCorrect === null ||
    notTrivialOrTemporary === null
  ) {
    return undefined;
  }
  return {
    grounded,
    correct,
    clear,
    useful,
    naturalStudentWording,
    categoryCorrect,
    notTrivialOrTemporary,
  };
}

function parseValidation(value: unknown): SeedValidationInfo | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }

  const record = value as Record<string, unknown>;
  const score = readFiniteScore(record.score);
  const reason = readNonEmptyString(record.reason);
  if (score === null || reason === null) {
    return undefined;
  }

  const components = parseValidationComponents(record.components);
  const unsupportedClaims = parseUnsupportedClaims(record.unsupportedClaims);

  // Legacy boolean-only records (pre-rubric).
  const legacyBooleans =
    typeof record.grounded === 'boolean' &&
    typeof record.correct === 'boolean' &&
    typeof record.clear === 'boolean' &&
    typeof record.useful === 'boolean';

  if (!components && !legacyBooleans) {
    // Accept numeric top-level components without nested components object.
    const topLevelComponents = parseValidationComponents(record);
    if (!topLevelComponents) {
      return undefined;
    }
    return {
      score,
      reason,
      components: topLevelComponents,
      ...(unsupportedClaims ? { unsupportedClaims } : {}),
      grounded: topLevelComponents.grounded,
      correct: topLevelComponents.correct,
      clear: topLevelComponents.clear,
      useful: topLevelComponents.useful,
    };
  }

  const validation: SeedValidationInfo = {
    score,
    reason,
  };

  if (components) {
    validation.components = components;
  }
  if (unsupportedClaims && unsupportedClaims.length > 0) {
    validation.unsupportedClaims = unsupportedClaims;
  } else if (unsupportedClaims) {
    validation.unsupportedClaims = [];
  }

  if (legacyBooleans) {
    validation.grounded = record.grounded as boolean;
    validation.correct = record.correct as boolean;
    validation.clear = record.clear as boolean;
    validation.useful = record.useful as boolean;
  } else if (components) {
    validation.grounded = components.grounded;
    validation.correct = components.correct;
    validation.clear = components.clear;
    validation.useful = components.useful;
  }

  return validation;
}

function parseSourceChunkIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const ids = value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item) => item.length > 0);
  return ids.length > 0 ? ids : undefined;
}

/**
 * Normalize a stored (or local fixture) seed record into the SeedExample shape.
 * Accepts dual AI field names (question/answer) and classic instruction/response.
 */
export function normalizeSeedExample(
  value: unknown,
  fallbackId?: string,
): SeedExample | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  const origin = record.origin;
  if (!isSeedOrigin(origin)) {
    return null;
  }

  const id = readNonEmptyString(record.id) ?? readNonEmptyString(fallbackId);
  const instruction =
    readNonEmptyString(record.instruction) ?? readNonEmptyString(record.question);
  const response =
    readNonEmptyString(record.response) ?? readNonEmptyString(record.answer);

  // A student gets the course's approved questions without their answers. Those
  // still count as questions somebody already added.
  if (!id || !instruction || (!response && record.mine !== false)) {
    return null;
  }

  const sourceChunkIds = parseSourceChunkIds(record.sourceChunkIds);
  const sourceSection =
    readNonEmptyString(record.sourceSection) ??
    (sourceChunkIds ? sourceChunkIds.join(', ') : null) ??
    (origin === 'ai_generated' ? 'General' : null);

  if (!sourceSection) {
    return null;
  }

  let difficulty: SeedDifficulty;
  if (isSeedDifficulty(record.difficulty)) {
    difficulty = record.difficulty;
  } else if (origin === 'ai_generated') {
    difficulty = 'Medium';
  } else {
    return null;
  }

  let directlyAnswered: boolean;
  if (typeof record.directlyAnswered === 'boolean') {
    directlyAnswered = record.directlyAnswered;
  } else if (origin === 'ai_generated') {
    directlyAnswered = true;
  } else {
    return null;
  }

  const category = readNonEmptyString(record.category);
  if (!category) {
    return null;
  }

  const seed: SeedExample = {
    id,
    instruction,
    response: response ?? '',
    category,
    sourceSection,
    difficulty,
    directlyAnswered,
    origin,
  };

  const notes = readNonEmptyString(record.notes);
  if (notes) {
    seed.notes = notes;
  }

  const createdAt = readNonEmptyString(record.createdAt);
  if (createdAt) {
    seed.createdAt = createdAt;
  }

  const status = readNonEmptyString(record.status);
  if (status) {
    seed.status = status;
  }

  const reviewStatus = readNonEmptyString(record.reviewStatus);
  if (reviewStatus) {
    seed.reviewStatus = reviewStatus;
  }

  const reviewNotes = readNonEmptyString(record.reviewNotes);
  if (reviewNotes) {
    seed.reviewNotes = reviewNotes;
  }

  const originalQuestion = readNonEmptyString(record.originalQuestion);
  if (originalQuestion) {
    seed.originalQuestion = originalQuestion;
  }

  const originalAnswer = readNonEmptyString(record.originalAnswer);
  if (originalAnswer) {
    seed.originalAnswer = originalAnswer;
  }

  if (record.wasEdited === true) {
    seed.wasEdited = true;
  }

  if (record.mine === true) {
    seed.mine = true;
  }

  const questionType = readNonEmptyString(record.questionType);
  if (questionType) {
    seed.questionType = questionType;
  }

  if (sourceChunkIds) {
    seed.sourceChunkIds = sourceChunkIds;
  }

  const validation = parseValidation(record.validation);
  if (validation) {
    seed.validation = validation;
  }

  return seed;
}
