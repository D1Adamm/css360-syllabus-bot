import { APPROACHES, approachLabel } from '../components/compare/approaches';
import comparisonData from '../data/comparisonData.json';
import type { ApproachStates } from '../context/comparisonRunner';
import type { EvaluationRecord, ModelKey } from '../types';
import { versionNumber } from './courseTraining';

export type Counts = Record<ModelKey, number>;

/** A question on the rating form. The last three are no longer asked. */
export type Criterion = 'preferredModel' | 'mostAccurate' | 'mostHelpful' | 'mostConcise' | 'bestGrounded';

const KEYS = APPROACHES.map(({ key }) => key);
const none = (): Counts => ({ base: 0, rag: 0, fineTuned: 0, fineTunedRag: 0 });

/**
 * Who chose what, out of the ratings that were asked. A rating without an
 * answer is left out, never counted as a vote against anything.
 */
export function tally(ratings: EvaluationRecord[], criterion: Criterion): { counts: Counts; of: number } {
  const counts = none();
  let of = 0;
  for (const rating of ratings) {
    const choice = rating[criterion];
    if (choice && choice in counts) {
      counts[choice] += 1;
      of += 1;
    }
  }
  return { counts, of };
}

/** How many ratings said an answer has something in it that is not in the syllabus. */
export function tallyReports(ratings: EvaluationRecord[]): { counts: Counts; of: number } {
  const counts = none();
  for (const rating of ratings) {
    for (const key of new Set(rating.hallucinationFlags)) {
      counts[key] += 1;
    }
  }
  return { counts, of: ratings.length };
}

export function leaders(counts: Counts): ModelKey[] {
  const most = Math.max(...KEYS.map((key) => counts[key]));
  return most === 0 ? [] : KEYS.filter((key) => counts[key] === most);
}

export function resultsHeadline(ratings: EvaluationRecord[]): string {
  const first = leaders(tally(ratings, 'preferredModel').counts).map(approachLabel);
  if (first.length === 1) {
    return ratings.length === 1 ? `The first student preferred ${first[0]}` : `Students preferred ${first[0]}`;
  }
  return first.length === 2 ? `Students are split between ${first[0]} and ${first[1]}` : 'Students have no favorite yet';
}

/* ---------------------------------------------------------------- versions */

/** The version of the course model a rating was made against. Null when it was not saved. */
export function ratedVersion(rating: EvaluationRecord): string | null {
  return rating.responses?.fineTunedRag?.modelVersion || rating.responses?.fineTuned?.modelVersion || null;
}

export interface VersionGroup {
  version: string | null;
  label: string;
  ratings: EvaluationRecord[];
}

/** Ratings of different model versions are never added together. Newest version first, unknown last. */
export function byVersion(ratings: EvaluationRecord[]): VersionGroup[] {
  const groups = new Map<string | null, EvaluationRecord[]>();
  for (const rating of ratings) {
    const version = ratedVersion(rating);
    groups.set(version, [...(groups.get(version) ?? []), rating]);
  }
  const order = (version: string | null) => (version === null ? -1 : Number(versionNumber(version)) || 0);
  return [...groups]
    .sort(([a], [b]) => order(b) - order(a))
    .map(([version, list]) => ({
      version,
      label: version === null ? 'No version saved' : `Version ${versionNumber(version)}`,
      ratings: list,
    }));
}

/* --------------------------------------------------------------- questions */

/*
 * Only for ratings from before a rating kept its own question. Nothing else
 * reads this file, and no page shows it.
 */
const OLD_QUESTIONS = new Map(
  (comparisonData as { id: string; question: string }[]).map(({ id, question }) => [id, question]),
);

export function questionOf(rating: EvaluationRecord): string {
  return rating.questionText?.trim() || OLD_QUESTIONS.get(rating.comparisonId) || rating.comparisonId;
}

/** Four answers that were rated, and every rating of exactly these four. */
export interface AnswerSet {
  answers: ApproachStates | null;
  ratings: EvaluationRecord[];
}

export interface QuestionResult {
  question: string;
  ratings: EvaluationRecord[];
  preferred: ModelKey[];
  reports: Counts;
  sets: AnswerSet[];
}

function answersOf(rating: EvaluationRecord): ApproachStates | null {
  const { responses } = rating;
  if (!responses) {
    return null;
  }
  return Object.fromEntries(
    KEYS.map((key) => {
      const one = responses[key];
      if (!one || one.error || !one.text?.trim()) {
        return [key, { status: 'error', message: one?.error || 'This answer was not saved.' }];
      }
      const model = [one.model, one.modelVersion && `version ${versionNumber(one.modelVersion)}`];
      return [
        key,
        {
          status: 'success',
          text: one.text,
          sources: one.sources ?? [],
          model: model.filter(Boolean).join(', ') || undefined,
        },
      ];
    }),
  ) as ApproachStates;
}

const plainWords = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Ratings by the question that was asked, most rated first.
 *
 * Grouped by the words of the question: every student who types one gets a new
 * id for it, and those are still the same question.
 */
export function byQuestion(ratings: EvaluationRecord[]): QuestionResult[] {
  const groups = new Map<string, EvaluationRecord[]>();
  for (const rating of ratings) {
    const key = plainWords(questionOf(rating)) || questionOf(rating);
    groups.set(key, [...(groups.get(key) ?? []), rating]);
  }
  return [...groups.values()]
    .map((list) => {
      const sets = new Map<string, AnswerSet>();
      for (const rating of list) {
        const answers = answersOf(rating);
        const key = answers ? JSON.stringify(KEYS.map((one) => rating.responses?.[one]?.text ?? '')) : '';
        const set = sets.get(key) ?? { answers, ratings: [] };
        set.ratings.push(rating);
        sets.set(key, set);
      }
      return {
        question: questionOf(list[0]!),
        ratings: list,
        preferred: leaders(tally(list, 'preferredModel').counts),
        reports: tallyReports(list).counts,
        sets: [...sets.values()].filter(({ answers }) => answers),
      };
    })
    .sort((a, b) => b.ratings.length - a.ratings.length || a.question.localeCompare(b.question));
}

export function withComments(ratings: EvaluationRecord[]): EvaluationRecord[] {
  return ratings.filter((rating) => rating.comment?.trim());
}

/* ------------------------------------------------------------- spreadsheet */

/**
 * One cell. Excel, Numbers and Sheets run a cell that starts with one of these
 * signs as a formula, and the text here was typed by students and written by
 * models, so it is marked as text.
 */
function cell(value: string | null | undefined): string {
  const text = value ?? '';
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** Everything saved with every rating, one rating to a row. */
export function ratingsAsSpreadsheet(ratings: EvaluationRecord[]): string {
  const name = (key: ModelKey | null | undefined) => (key ? approachLabel(key) : '');
  const columns: [string, (rating: EvaluationRecord) => string | null | undefined][] = [
    ['Rated at', (one) => one.createdAt],
    ['Question', questionOf],
    ['Prefer overall', (one) => name(one.preferredModel)],
    ['Most accurate', (one) => name(one.mostAccurate)],
    ['Says something not in the syllabus', (one) => one.hallucinationFlags.map(approachLabel).join('; ')],
    ['Comment', (one) => one.comment],
    ['Course model version', ratedVersion],
    ...APPROACHES.flatMap(({ key, label }): typeof columns => [
      [`${label}: answer`, (one) => one.responses?.[key]?.text],
      [`${label}: why there is no answer`, (one) => one.responses?.[key]?.error],
      [`${label}: syllabus parts used`, (one) => one.responses?.[key]?.sources?.join('; ')],
      [`${label}: model`, (one) => one.responses?.[key]?.model],
      [`${label}: model version`, (one) => one.responses?.[key]?.modelVersion],
      [`${label}: engine`, (one) => one.responses?.[key]?.engine],
    ]),
    ['Most helpful (no longer asked)', (one) => name(one.mostHelpful)],
    ['Most concise (no longer asked)', (one) => name(one.mostConcise)],
    ['Closest to the syllabus (no longer asked)', (one) => name(one.bestGrounded)],
    ['Student number', (one) => one.participantId],
    ['Course id', (one) => one.courseId],
    ['Question id', (one) => one.comparisonId],
    ['Comparison id', (one) => one.runId],
    ['Rating id', (one) => one.id],
  ];
  const rows = [
    columns.map(([title]) => cell(title)),
    ...ratings.map((rating) => columns.map(([, read]) => cell(read(rating)))),
  ];
  // The mark at the start makes Excel read accents and quotes correctly.
  return `\uFEFF${rows.map((row) => row.join(',')).join('\r\n')}\r\n`;
}
