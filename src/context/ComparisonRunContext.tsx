import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import {
  readStoredRun,
  readUnfinishedRun,
  removeStoredRun,
  removeUnfinishedRun,
  writeStoredRun,
  writeUnfinishedRun,
  type ComparisonRun,
  type UnfinishedRun,
} from './comparisonRun';
import {
  generateRunId,
  LOADING_STATES,
  runFourConditions,
  stateOf,
  type ApproachStates,
} from './comparisonRunner';

import type { PlaceInLine } from '../lib/httpClient';
import type { ModelKey } from '../types';

export type { ComparisonRun, ComparisonRunResponse } from './comparisonRun';

/** The comparison a course is asking right now, or last asked this visit. */
export interface ActiveComparison {
  question: string;
  states: ApproachStates;
  isRunning: boolean;
  /** Where in line it is, until its first new answer arrives. */
  line?: PlaceInLine | null;
}

interface ComparisonRunContextValue {
  getRun: (courseId: string) => ComparisonRun | null;
  saveRun: (run: ComparisonRun) => void;
  clearRun: (courseId: string) => void;
  /**
   * Record that the course's stored run `runId` has been rated. The run stays
   * (so Evaluate can show what was rated), marked so it is not offered for
   * rating again. A no-op when the stored run is a different one — a newer
   * comparison may have settled while the rating was being saved, and marking
   * that one would lock the student out of rating answers they never rated.
   */
  markRated: (courseId: string, runId: string, evaluationId?: string | null) => void;
  /** The live comparison for a course, if one was asked this visit. */
  getActive: (courseId: string) => ActiveComparison | null;
  /**
   * Ask the four conditions. Ignored while this course already has a
   * comparison running, so a remounted page or a double click never sends a
   * second set of requests. With `instead`, the running one is given up, and
   * with it its place in line.
   */
  startComparison: (
    courseId: string,
    question: string,
    matchedComparisonId: string | null,
    options?: { instead?: boolean },
  ) => void;
  /**
   * Carry on with a comparison that a page reload cut short: the answers that
   * had arrived are kept, and only the missing ones are asked for.
   */
  resumeComparison: (courseId: string) => void;
}

const ComparisonRunContext = createContext<ComparisonRunContextValue | null>(null);

/**
 * Comparison state for the whole application, per course.
 *
 * Mounted above the routes, so it outlives any page: a student can ask, go to
 * Contribute or Home while the answers generate, and come back to the same
 * question with whichever answers have arrived. The requests belong to this
 * provider, not to the Compare page, so leaving the page cancels nothing.
 *
 * Completed runs are mirrored to `sessionStorage`, and so are the answers of a
 * comparison still running, so a reload of the tab loses neither.
 */
export function ComparisonRunProvider({ children }: { children: React.ReactNode }) {
  // Kept in state as well as storage so navigating between Compare and
  // Evaluate re-renders without a storage read race.
  const [runs, setRuns] = useState<Record<string, ComparisonRun>>({});
  const [active, setActive] = useState<Record<string, ActiveComparison>>({});
  // Synchronous per-course lock: state updates are asynchronous, and a double
  // click must not slip a second comparison past a not-yet-rendered flag.
  const running = useRef<Map<string, AbortController>>(new Map());

  const getRun = useCallback(
    (courseId: string) => runs[courseId] ?? readStoredRun(courseId),
    [runs],
  );

  const saveRun = useCallback((run: ComparisonRun) => {
    writeStoredRun(run);
    setRuns((current) => ({ ...current, [run.courseId]: run }));
  }, []);

  /**
   * Forget the course's run and its on-screen comparison together. Clearing
   * only the stored run left Compare showing the same settled answers with an
   * "Evaluate these responses" link that led to "Nothing to evaluate yet".
   */
  const clearRun = useCallback((courseId: string) => {
    removeStoredRun(courseId);
    setRuns((current) => {
      const next = { ...current };
      delete next[courseId];
      return next;
    });
    setActive((current) => {
      if (!current[courseId] || current[courseId].isRunning) {
        // A comparison still generating is left alone; it saves its own run.
        return current;
      }
      const next = { ...current };
      delete next[courseId];
      return next;
    });
  }, []);

  const markRated = useCallback(
    (courseId: string, runId: string, evaluationId: string | null = null) => {
      // Read the run as it is *now*, not as it was when this callback was
      // created: the rating's request may have outlasted a newer comparison.
      setRuns((current) => {
        const stored = current[courseId] ?? readStoredRun(courseId);
        if (!stored || stored.runId !== runId) {
          return current;
        }
        const rated = { ...stored, ratedAt: new Date().toISOString(), evaluationId };
        writeStoredRun(rated);
        return { ...current, [courseId]: rated };
      });
    },
    [],
  );

  const getActive = useCallback((courseId: string) => active[courseId] ?? null, [active]);

  const run = useCallback(
    (asked: UnfinishedRun, instead = false) => {
      const unfinished = { ...asked, comparisonId: asked.comparisonId ?? generateRunId() };
      const { courseId, question, matchedComparisonId, responses: already, comparisonId } = unfinished;
      if (!question || (running.current.has(courseId) && !instead)) {
        return;
      }
      running.current.get(courseId)?.abort();
      const giveUp = new AbortController();
      running.current.set(courseId, giveUp);
      const states: ApproachStates = { ...LOADING_STATES };
      for (const key of Object.keys(states) as ModelKey[]) {
        const received = already[key];
        if (received) {
          states[key] = stateOf(received);
        }
      }
      setActive((current) => ({
        ...current,
        [courseId]: { question, states, isRunning: true },
      }));
      let received = already;
      writeUnfinishedRun(unfinished);

      void runFourConditions(
        courseId,
        question,
        {
          onSettled: (key, state, response) => {
            received = { ...received, [key]: response };
            writeUnfinishedRun({ ...unfinished, responses: received });
            setActive((current) => {
              const entry = current[courseId];
              if (!entry) {
                return current;
              }
              return {
                ...current,
                [courseId]: { ...entry, line: null, states: { ...entry.states, [key]: state } },
              };
            });
          },
          onLine: (line) => {
            setActive((current) => {
              const entry = current[courseId];
              return entry && !giveUp.signal.aborted
                ? { ...current, [courseId]: { ...entry, line } }
                : current;
            });
          },
        },
        { already, comparisonId, signal: giveUp.signal },
      ).then((responses) => {
        if (giveUp.signal.aborted) {
          return;
        }
        running.current.delete(courseId);
        removeUnfinishedRun(courseId);
        setActive((current) => {
          const entry = current[courseId];
          return entry
            ? { ...current, [courseId]: { ...entry, line: null, isRunning: false } }
            : current;
        });
        saveRun({
          runId: generateRunId(),
          courseId,
          question,
          matchedComparisonId,
          createdAt: new Date().toISOString(),
          responses,
        });
      });
    },
    [saveRun],
  );

  const startComparison = useCallback(
    (
      courseId: string,
      question: string,
      matchedComparisonId: string | null,
      { instead = false }: { instead?: boolean } = {},
    ) => run({ courseId, question: question.trim(), matchedComparisonId, responses: {} }, instead),
    [run],
  );

  const resumeComparison = useCallback(
    (courseId: string) => {
      const unfinished = readUnfinishedRun(courseId);
      if (unfinished) {
        run(unfinished);
      }
    },
    [run],
  );

  const value = useMemo(
    () => ({ getRun, saveRun, clearRun, markRated, getActive, startComparison, resumeComparison }),
    [getRun, saveRun, clearRun, markRated, getActive, startComparison, resumeComparison],
  );

  return (
    <ComparisonRunContext.Provider value={value}>{children}</ComparisonRunContext.Provider>
  );
}

export function useComparisonRunStore(): ComparisonRunContextValue {
  const value = useContext(ComparisonRunContext);
  if (!value) {
    throw new Error('useComparisonRunStore requires a ComparisonRunProvider.');
  }
  return value;
}
