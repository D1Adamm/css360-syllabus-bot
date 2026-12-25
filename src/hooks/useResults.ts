import { useCallback, useEffect, useState } from 'react';
import { fetchCourseModel, getServingVersion } from '../lib/courseModelDb';
import { fetchEvaluations } from '../lib/evaluationsDb';
import type { EvaluationRecord } from '../types';

export type ResultsState =
  | { status: 'loading' }
  | { status: 'error' }
  /** `inUse` is the version the class has now, or null when there is none or it could not be read. */
  | { status: 'ready'; ratings: EvaluationRecord[]; inUse: string | null };

export function useResults(courseId: string): { state: ResultsState; retry: () => void } {
  const [state, setState] = useState<ResultsState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let left = false;
    setState({ status: 'loading' });
    Promise.all([
      fetchEvaluations(courseId),
      fetchCourseModel(courseId).then(
        (registry) => (registry ? (getServingVersion(registry)?.version ?? null) : null),
        () => null,
      ),
    ]).then(
      ([ratings, inUse]) => !left && setState({ status: 'ready', ratings, inUse }),
      () => !left && setState({ status: 'error' }),
    );
    return () => {
      left = true;
    };
  }, [courseId, attempt]);

  return { state, retry: useCallback(() => setAttempt((one) => one + 1), []) };
}
