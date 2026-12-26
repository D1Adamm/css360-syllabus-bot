import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchFineTunedHealth } from '../lib/adminApi';
import { listCourseSeeds, type CourseSeedReviewRecord } from '../lib/api';
import { fetchCourseModel } from '../lib/courseModelDb';
import { fetchCourseModelRequest } from '../lib/courseModelRequestDb';
import { describeTraining, type TrainingFacts, type TrainingView } from '../lib/courseTraining';
import { fetchCourseTrainingRuns } from '../lib/trainingRunDb';

/** Read again this often while something is under way on another computer. */
const WATCH_MS = 20_000;

export type CourseTrainingState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; facts: TrainingFacts; view: TrainingView };

/** The versions the server can answer with for a course. Null when it did not say. */
async function readServable(courseId: string): Promise<string[] | null> {
  try {
    const health = await fetchFineTunedHealth();
    if (health.status !== 'ok' || !health.courses) {
      return null;
    }
    return health.courses.find((course) => course.courseId === courseId)?.versions ?? [];
  } catch {
    return null;
  }
}

/**
 * A course's model and everything on the way to the next one, read together so
 * the parts cannot disagree on the page.
 *
 * What was read once stays when a later read fails: nothing about the course
 * changed because the connection dropped.
 */
export function useCourseTraining(courseId: string, admin: boolean) {
  const [state, setState] = useState<CourseTrainingState>({ status: 'loading' });
  const questions = useRef<CourseSeedReviewRecord[] | null>(null);
  /** Only the newest read counts; an older one can finish after it. */
  const turn = useRef(0);

  const load = useCallback(
    async (withQuestions: boolean) => {
      const mine = ++turn.current;
      try {
        const [registry, request, runs, servable, seeds] = await Promise.all([
          fetchCourseModel(courseId),
          fetchCourseModelRequest(courseId),
          admin ? fetchCourseTrainingRuns(courseId) : null,
          admin ? readServable(courseId) : null,
          withQuestions
            ? listCourseSeeds(courseId).then(
                (response) => response.seeds ?? [],
                () => null,
              )
            : null,
        ]);
        if (mine !== turn.current) {
          return;
        }
        questions.current = seeds ?? questions.current;
        const facts = { registry, request, runs, servable, questions: questions.current };
        setState({ status: 'ready', facts, view: describeTraining(facts) });
      } catch {
        if (mine === turn.current) {
          setState((current) => (current.status === 'ready' ? current : { status: 'error' }));
        }
      }
    },
    [admin, courseId],
  );

  useEffect(() => {
    questions.current = null;
    setState({ status: 'loading' });
    void load(true);
    return () => {
      turn.current += 1;
    };
  }, [load]);

  const stage = state.status === 'ready' ? state.view.stage : 'idle';
  const watching = stage !== 'idle' && stage !== 'failed';
  useEffect(() => {
    if (!watching) {
      return;
    }
    const timer = setInterval(() => void load(false), WATCH_MS);
    return () => clearInterval(timer);
  }, [load, watching]);

  const refresh = useCallback(() => load(true), [load]);
  return { state, refresh };
}
