import { useCallback, useEffect, useMemo } from 'react';
import { useComparisonRunStore } from '../context/ComparisonRunContext';
import type { PlaceInLine } from '../lib/httpClient';
import { stateOf, IDLE_STATES, type ApproachStates } from '../context/comparisonRunner';

export type { ApproachState, ApproachStates } from '../context/comparisonRunner';

export interface UseComparisonRunResult {
  states: ApproachStates;
  activeQuestion: string;
  isRunning: boolean;
  /** Where in line the question is, while it waits for its turn. */
  line: PlaceInLine | null;
  run: (question: string, matchedComparisonId: string | null, options?: { instead?: boolean }) => void;
}

/**
 * The Ask and rate page's view of this course's comparison.
 *
 * The comparison itself lives in `ComparisonRunProvider`, above the routes, so
 * a page that unmounts mid-comparison and mounts again reads the same question,
 * the same pending answers and whichever have arrived since. After a reload it
 * shows the last finished comparison, or carries on with an unfinished one.
 * Asking again while one is running does nothing.
 */
export function useComparisonRun(courseId: string): UseComparisonRunResult {
  const { getActive, getRun, startComparison, resumeComparison } = useComparisonRunStore();
  const active = getActive(courseId);
  const stored = active ? null : getRun(courseId);

  useEffect(() => {
    resumeComparison(courseId);
  }, [courseId, resumeComparison]);

  const run = useCallback(
    (question: string, matchedComparisonId: string | null, options?: { instead?: boolean }) =>
      startComparison(courseId, question, matchedComparisonId, options),
    [courseId, startComparison],
  );

  const storedStates = useMemo<ApproachStates>(
    () =>
      stored
        ? {
            base: stateOf(stored.responses.base),
            rag: stateOf(stored.responses.rag),
            fineTuned: stateOf(stored.responses.fineTuned),
            fineTunedRag: stateOf(stored.responses.fineTunedRag),
          }
        : IDLE_STATES,
    [stored],
  );

  return {
    states: active?.states ?? storedStates,
    activeQuestion: active?.question ?? stored?.question ?? '',
    isRunning: active?.isRunning ?? false,
    line: active?.line ?? null,
    run,
  };
}
