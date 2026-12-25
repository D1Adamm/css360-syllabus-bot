import type { CourseSeedReviewRecord } from './api';
import { exampleQuestion, resolveExampleStatus } from './exampleCounts';

/**
 * Exact-duplicate questions, flagged for the professor's eye only.
 *
 * This is not a similarity detector and must not become one. Two questions
 * match when they are the same words, whatever the capitals and punctuation,
 * and wherever they came from. Anything fuzzier is a judgement, and judgement
 * is the professor's job.
 *
 * The words compared are the ones on the page. The stored
 * `normalizedQuestionKey` is written once and not when a question is edited.
 */

const NON_ALNUM = /[^a-z0-9\s]+/g;
const WHITESPACE = /\s+/g;

/** Mirrors the backend's `normalize_question_for_dedupe`. */
export function normalizeQuestionKey(question: string): string {
  return question
    .trim()
    .toLowerCase()
    .replace(NON_ALNUM, ' ')
    .replace(WHITESPACE, ' ')
    .trim();
}

/**
 * Ids of every example whose question is word-for-word another's.
 *
 * All members of a repeated group are returned, not just the later ones: the
 * professor decides which copy to keep, so neither is privileged. A rejected
 * copy is settled, so it no longer counts.
 */
export function findDuplicateExampleIds(
  examples: CourseSeedReviewRecord[],
): Set<string> {
  const byKey = new Map<string, string[]>();

  for (const example of examples) {
    const id = String(example.id || '').trim();
    const key = normalizeQuestionKey(exampleQuestion(example));
    if (!id || !key || resolveExampleStatus(example) === 'rejected') {
      continue;
    }
    const group = byKey.get(key);
    if (group) {
      group.push(id);
    } else {
      byKey.set(key, [id]);
    }
  }

  const duplicates = new Set<string>();
  for (const group of byKey.values()) {
    if (group.length > 1) {
      for (const id of group) {
        duplicates.add(id);
      }
    }
  }
  return duplicates;
}
