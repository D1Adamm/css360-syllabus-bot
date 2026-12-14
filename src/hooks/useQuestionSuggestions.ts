import { useEffect, useMemo, useState } from 'react';
import { listCourseSeeds } from '../lib/api';
import { fetchInstantQuestions } from '../lib/classroomPreparation';
import { exampleQuestion, resolveExampleStatus } from '../lib/exampleCounts';

/**
 * Suggested questions for one course's Compare page.
 *
 * These used to come from `data/comparisonData.json` — a fixed list written for
 * CSS 360. Several of its entries assume that course's specific practices
 * ("What do students do during standup?", "Can grade questions be discussed in
 * Discord?", "Can the final reflection receive the normal extension?"), so on
 * any other course they were presented as that course's questions while being
 * about something else entirely. On an Open Source Studio syllabus, half of
 * them are unanswerable.
 *
 * The honest source is the course's own approved examples: written against that
 * syllabus and checked by that instructor. When a course has none yet, we fall
 * back to questions that are genuinely true of any course rather than
 * borrowing another course's.
 *
 * Questions whose answers are already prepared for class (`instant`) come
 * first: they answer at once and cost the server nothing, which is what keeps
 * a busy class moving. They are approved course questions too, so this only
 * reorders and extends the list; it never adds anything unreviewed.
 */

/** Safe for any syllabus. No course-specific practice is assumed. */
export const GENERIC_SUGGESTIONS = [
  'Is there a required textbook?',
  'How should I contact the instructor?',
  'When are assignments normally due?',
  'What is the late work policy?',
  'Are there exams in this course?',
] as const;

export type SuggestionSource = 'course' | 'generic';

export interface QuestionSuggestions {
  /** Empty while loading — never pre-seeded with the generic fallback. */
  questions: string[];
  /** The prepared ones among them, which answer at once. May be empty. */
  instant: string[];
  /** Lets the UI say where these came from instead of implying provenance. */
  source: SuggestionSource;
  loading: boolean;
}

/*
 * While the request is in flight the hook reports no suggestions at all.
 *
 * It used to seed state with the generic list and flip to the course's own
 * questions a tick later, which made every hard refresh flash a set of
 * questions that were not this course's. The generic list is a fallback for a
 * course that genuinely has no approved examples — a resolved answer, not a
 * placeholder — so it must not appear until we know that is the case.
 */
const LOADING: QuestionSuggestions = {
  questions: [],
  instant: [],
  source: 'generic',
  loading: true,
};

const MAX_SUGGESTIONS = 6;

/** Approved and approved-after-editing examples are the reviewed ones. */
function isReviewedApproved(status: string): boolean {
  return status === 'approved' || status === 'edited';
}

/** Most prepared questions put ahead of the course's own suggestions. */
const MAX_INSTANT = 12;

function mergeInstant(state: QuestionSuggestions, instant: string[]): QuestionSuggestions {
  if (state.loading || instant.length === 0) {
    return { ...state, instant: [] };
  }
  const seen = new Set<string>();
  const questions: string[] = [];
  for (const question of [...instant.slice(0, MAX_INSTANT), ...state.questions]) {
    const key = question.trim().toLowerCase();
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    questions.push(question);
  }
  return { questions, instant: instant.slice(0, MAX_INSTANT), source: 'course', loading: false };
}

export function useQuestionSuggestions(courseId: string): QuestionSuggestions {
  const [state, setState] = useState<QuestionSuggestions>(LOADING);
  const [instant, setInstant] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    setInstant([]);
    void fetchInstantQuestions(courseId).then((questions) => {
      if (!cancelled) {
        setInstant(questions);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [courseId]);

  useEffect(() => {
    let cancelled = false;

    setState(LOADING);

    void listCourseSeeds(courseId)
      .then((response) => {
        if (cancelled) {
          return;
        }

        const seen = new Set<string>();
        const questions: string[] = [];

        for (const seed of response.seeds ?? []) {
          if (!isReviewedApproved(resolveExampleStatus(seed))) {
            continue;
          }
          const question = exampleQuestion(seed);
          const key = question.toLowerCase();
          if (!question || seen.has(key)) {
            continue;
          }
          seen.add(key);
          questions.push(question);
          if (questions.length >= MAX_SUGGESTIONS) {
            break;
          }
        }

        setState(
          questions.length > 0
            ? { questions, instant: [], source: 'course', loading: false }
            : { questions: [...GENERIC_SUGGESTIONS], instant: [], source: 'generic', loading: false },
        );
      })
      .catch(() => {
        // Suggestions are a convenience. A failure here must never block the
        // question box, so fall back quietly rather than surfacing an error.
        if (!cancelled) {
          setState({
            questions: [...GENERIC_SUGGESTIONS],
            instant: [],
            source: 'generic',
            loading: false,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [courseId]);

  return useMemo(() => mergeInstant(state, instant), [state, instant]);
}
