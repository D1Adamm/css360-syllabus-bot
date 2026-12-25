import type { EvaluationRecord, ModelKey } from '../types';

const MODEL_KEYS: ModelKey[] = ['base', 'rag', 'fineTuned', 'fineTunedRag'];

function isValidModelKey(value: unknown): value is ModelKey {
  return typeof value === 'string' && MODEL_KEYS.includes(value as ModelKey);
}

/**
 * An optional field that was not set.
 *
 * `null` counts, not only `undefined`. The API serializes an unset optional
 * column as JSON `null` — `comment`, `runId`, `questionText` and now the
 * retired criteria all arrive that way — and a guard that accepted only
 * `undefined` rejected the whole record, which for `comment` meant every
 * rating a student submitted without a note was dropped before it reached the
 * results page.
 */
function isAbsent(value: unknown): boolean {
  return value === undefined || value === null;
}

/**
 * A criterion the form no longer asks for: valid when absent, and valid when
 * present with a real approach. Never valid as some other value — a record
 * carrying `mostHelpful: "gpt4"` is a record we cannot read, and dropping it is
 * still the right answer.
 */
function isOptionalModelKey(value: unknown): value is ModelKey | undefined {
  return isAbsent(value) || isValidModelKey(value);
}

export function isEvaluationRecord(value: unknown): value is EvaluationRecord {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const record = value as EvaluationRecord;

  return (
    typeof record.id === 'string' &&
    typeof record.comparisonId === 'string' &&
    isValidModelKey(record.mostAccurate) &&
    isOptionalModelKey(record.mostHelpful) &&
    isOptionalModelKey(record.mostConcise) &&
    isOptionalModelKey(record.bestGrounded) &&
    isValidModelKey(record.preferredModel) &&
    Array.isArray(record.hallucinationFlags) &&
    record.hallucinationFlags.every(isValidModelKey) &&
    (isAbsent(record.comment) || typeof record.comment === 'string') &&
    typeof record.createdAt === 'string'
  );
}

export function generateEvaluationId(): string {
  const timestamp = Date.now();
  const random = Math.random().toString(36).slice(2, 8);
  return `evaluation-${timestamp}-${random}`;
}
