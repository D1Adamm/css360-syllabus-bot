import type { CourseSeedReviewRecord, SeedReviewStatus } from './api';
import { exampleAnswer, exampleQuestion, exampleWasEdited, resolveExampleStatus } from './exampleCounts';

/** The tabs of the Questions page. An edited question waits with the others. */
export type QuestionTab = 'review' | 'approved' | 'rejected' | 'all';

export const QUESTION_TABS: { id: QuestionTab; label: string }[] = [
  { id: 'review', label: 'To review' },
  { id: 'approved', label: 'Approved' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'all', label: 'All' },
];

export interface CourseQuestion {
  id: string;
  /**
   * The question's number in its course, oldest first. The page and the
   * download show the same one, so "question 12" means one thing in both. A
   * new question takes the next number. Only deleting one moves the later ones.
   */
  number: number;
  question: string;
  answer: string;
  status: SeedReviewStatus;
  tab: Exclude<QuestionTab, 'all'>;
  category: string;
  /** Where in the syllabus the answer comes from, when that is known. */
  section: string;
  /** The words of the syllabus that support the answer, when they were kept. */
  quote: string;
  note: string;
  edited: boolean;
  /** Before the first edit. Null when it was never edited. */
  original: { question: string; answer: string } | null;
  /** What the answer says that the syllabus does not. */
  unsupported: string[];
  /** The fact it was written from. Questions about one fact share it. */
  factId: string;
  fromStudent: boolean;
  /** Written by a person, so it can be deleted. A generated one is rejected instead. */
  deletable: boolean;
}

/** `manual_seed_import.APPROVED_REVIEW_NOTE`: put there by the import, not by a person. */
const IMPORT_NOTE = 'Imported as approved by the staff member who authored it.';

/** What the backend fills in when nobody said where an answer comes from. */
const NO_SECTION = new Set(['', 'general', 'not specified', 'syllabus']);

const text = (value: unknown) => String(value ?? '').trim();

export function tabOf(status: string): Exclude<QuestionTab, 'all'> {
  return status === 'approved' || status === 'rejected' ? status : 'review';
}

/** The backend lists the newest first; the page counts up from the oldest. */
export function toCourseQuestions(records: CourseSeedReviewRecord[]): CourseQuestion[] {
  return records
    .map((record, index): CourseQuestion => {
      const status = resolveExampleStatus(record);
      const section = text(record.sourceSection);
      const note = text(record.reviewNotes);
      const question = exampleQuestion(record);
      const answer = exampleAnswer(record);
      const before = {
        question: text(record.originalQuestion) || question,
        answer: text(record.originalAnswer) || answer,
      };
      const edited = exampleWasEdited(record);
      return {
        id: text(record.id),
        number: records.length - index,
        question,
        answer,
        status: (['approved', 'rejected', 'edited'].includes(status)
          ? status
          : 'generated') as SeedReviewStatus,
        tab: tabOf(status),
        category: text(record.category),
        section: NO_SECTION.has(section.toLowerCase()) ? '' : section,
        quote: text(record.evidenceQuote),
        note: note === IMPORT_NOTE ? '' : note,
        edited,
        original:
          edited && (before.question !== question || before.answer !== answer) ? before : null,
        unsupported: (record.validation?.unsupportedClaims ?? []).map(text).filter(Boolean),
        factId: text(record.factId),
        fromStudent: text(record.origin) === 'user',
        deletable: ['user', 'prototype'].includes(text(record.origin)),
      };
    })
    .reverse();
}

/**
 * The question numbers in a search, or null when it is a search for words.
 *
 * "12", "#12", "3, 8 and 41" and "5-9" all work, so a list of numbers can be
 * pasted in as it was given.
 */
export function numbersIn(search: string): ReadonlySet<number> | null {
  const cleaned = search
    .toLowerCase()
    .replace(/\b(questions?|and|to)\b/g, (word) => (word === 'to' ? '-' : ' '))
    .replace(/\s*[-–]\s*/g, '-')
    .trim();
  if (!/\d/.test(cleaned) || !/^[\d\s,;#&.-]+$/.test(cleaned)) {
    return null;
  }
  const numbers = new Set<number>();
  for (const [, first, last] of cleaned.matchAll(/(\d+)(?:-#?(\d+))?/g)) {
    const from = Number(first);
    const until = last ? Number(last) : from;
    for (let n = from; n <= Math.min(until, from + 999); n += 1) {
      numbers.add(n);
    }
  }
  return numbers;
}

export function matchesSearch(question: CourseQuestion, search: string): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) {
    return true;
  }
  const numbers = numbersIn(needle);
  if (numbers) {
    return numbers.has(question.number);
  }
  return [question.question, question.answer, question.category, question.section, question.note]
    .join(' ')
    .toLowerCase()
    .includes(needle);
}

export function stateLabel(question: CourseQuestion): string {
  if (question.tab !== 'review') {
    return question.tab === 'approved' ? 'Approved' : 'Rejected';
  }
  return question.status === 'edited' ? 'To review (edited)' : 'To review';
}

/**
 * The questions as one text file, for reading or for giving to ChatGPT.
 *
 * Plain text on purpose: anything opens it, and it keeps its shape when pasted.
 */
export function questionsAsText(
  questions: CourseQuestion[],
  { course, tab, date = new Date() }: { course: string; tab: QuestionTab; date?: Date },
): string {
  const label = tab === 'all' ? 'All questions' : QUESTION_TABS.find(({ id }) => id === tab)!.label;
  const day = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const count = `${questions.length} question${questions.length === 1 ? '' : 's'}`;
  const one = (item: CourseQuestion) =>
    [
      `Question ${item.number}`,
      `State: ${stateLabel(item)}`,
      `Question: ${item.question}`,
      `Answer: ${item.answer}`,
      `Syllabus${item.section ? ` (${item.section})` : ''}: ${item.quote || 'no text was saved with this question'}`,
      ...item.unsupported.map((claim) => `Not in the syllabus: ${claim}`),
      ...(item.note ? [`Note: ${item.note}`] : []),
    ].join('\n');
  return `${[`${course}\n${label}, ${count}, ${day}`, ...questions.map(one)].join('\n\n')}\n`;
}
