import { useCallback, useEffect, useReducer } from 'react';
import {
  answeredBy,
  generateRunId,
  IDLE_STATES,
  LOADING_STATES,
  runFourConditions,
  stateOf,
  type ApproachStates,
} from '../context/comparisonRunner';
import type { ComparisonRunResponse } from '../context/comparisonRun';
import type { Role } from '../context/role';
import type { PlaceInLine } from '../lib/httpClient';
import type { ModelKey } from '../types';

export interface UseStaffComparisonResult {
  states: ApproachStates;
  question: string;
  isRunning: boolean;
  line: PlaceInLine | null;
  ask: (question: string) => void;
}

interface Comparison {
  question: string;
  states: ApproachStates;
  isRunning: boolean;
  line?: PlaceInLine | null;
}

/** A question still being answered, so a reload carries on instead of starting over. */
interface Unfinished {
  owner: string;
  question: string;
  responses: Partial<Record<ModelKey, ComparisonRunResponse>>;
  comparisonId?: string;
}

/*
 * The comparisons on screen or still being answered, by person and course.
 * They live outside the page, so leaving it and coming back, or reloading it,
 * does not free the box to send a second set of requests while the first one
 * is still being answered. Once answered and off screen, one is forgotten.
 */
const comparisons = new Map<string, Comparison>();
const watchers = new Map<string, Set<() => void>>();

const storageKey = (courseId: string) => `sml.staffAsking.${courseId}`;

function readUnfinished(courseId: string, owner: string): Unfinished | null {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(storageKey(courseId)) ?? 'null') as Unfinished | null;
    return kept && kept.owner === owner && typeof kept.question === 'string' && kept.responses
      ? kept
      : null;
  } catch {
    return null;
  }
}

function writeUnfinished(courseId: string, unfinished: Unfinished | null) {
  try {
    if (unfinished) {
      window.sessionStorage.setItem(storageKey(courseId), JSON.stringify(unfinished));
    } else {
      window.sessionStorage.removeItem(storageKey(courseId));
    }
  } catch {
    // Best effort: without storage only a reload is not carried on.
  }
}

function update(key: string, comparison: Comparison) {
  comparisons.set(key, comparison);
  const watching = watchers.get(key);
  if (!comparison.isRunning && !watching) {
    comparisons.delete(key);
  }
  watching?.forEach((redraw) => redraw());
}

function start(courseId: string, audience: Role, asked: Unfinished) {
  const unfinished = { ...asked, comparisonId: asked.comparisonId ?? generateRunId() };
  const key = `${unfinished.owner} ${courseId}`;
  // Read synchronously, so a double click cannot slip a second set past it.
  if (!unfinished.question || comparisons.get(key)?.isRunning) {
    return;
  }
  const { question } = unfinished;
  let { responses } = unfinished;
  const states: ApproachStates = { ...LOADING_STATES };
  for (const [approach, response] of Object.entries(responses) as [ModelKey, ComparisonRunResponse][]) {
    const state = stateOf(response);
    states[approach] =
      state.status === 'success' && response.model
        ? { ...state, model: answeredBy(response.model, response.modelVersion) }
        : state;
  }
  writeUnfinished(courseId, unfinished);
  update(key, { question, states, isRunning: true });

  void runFourConditions(
    courseId,
    question,
    {
      onSettled: (approach, state, response) => {
        const current = comparisons.get(key)!;
        responses = { ...responses, [approach]: response };
        writeUnfinished(courseId, { ...unfinished, responses });
        update(key, { ...current, line: null, states: { ...current.states, [approach]: state } });
      },
      onLine: (line) => update(key, { ...comparisons.get(key)!, line }),
    },
    { audience, includeModel: true, already: responses, comparisonId: unfinished.comparisonId },
  ).finally(() => {
    writeUnfinished(courseId, null);
    update(key, { ...comparisons.get(key)!, line: null, isRunning: false });
  });
}

/**
 * A staff member's own comparison, for the staff Ask page.
 *
 * The same four requests the student page makes (`runFourConditions`), and
 * deliberately none of its bookkeeping. The student flow's comparisons live in
 * `ComparisonRunProvider` and stay in `sessionStorage` to be rated; a staff
 * question kept there could be rated into the study by anyone holding a
 * participant session. This one is kept apart, under its own key and only
 * until its four answers are in.
 *
 * One question at a time: asking again before then does nothing.
 *
 * `audience` is the signed-in staff role, so a failed condition reads in
 * staff terms (an administrator sees the backend's own reason). Each answer
 * reports the model and version that produced it. `owner` is who is signed in:
 * the next person on the same computer never sees this one's question.
 */
export function useStaffComparison(
  courseId: string,
  audience: Role,
  owner: string,
): UseStaffComparisonResult {
  const key = `${owner} ${courseId}`;
  const [, redraw] = useReducer((count: number) => count + 1, 0);

  useEffect(() => {
    const watching = watchers.get(key) ?? new Set();
    watchers.set(key, watching.add(redraw));
    const unfinished = readUnfinished(courseId, owner);
    if (unfinished) {
      start(courseId, audience, unfinished);
    }
    redraw();
    return () => {
      watching.delete(redraw);
      if (watching.size === 0) {
        watchers.delete(key);
        if (!comparisons.get(key)?.isRunning) {
          comparisons.delete(key);
        }
      }
    };
  }, [key, courseId, audience, owner]);

  const ask = useCallback(
    (raw: string) => start(courseId, audience, { owner, question: raw.trim(), responses: {} }),
    [courseId, audience, owner],
  );

  const now = comparisons.get(key);
  return {
    states: now?.states ?? IDLE_STATES,
    question: now?.question ?? '',
    isRunning: now?.isRunning ?? false,
    line: now?.line ?? null,
    ask,
  };
}
