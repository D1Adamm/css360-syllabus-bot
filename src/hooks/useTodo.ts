import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchCourseChunks, fetchModelReadiness, type ModelReadiness } from '../lib/adminApi';
import { listCourseSeeds } from '../lib/api';
import { formatCourseCode } from '../lib/courseLabels';
import { fetchCourseModel } from '../lib/courseModelDb';
import { fetchCourseModelRequest } from '../lib/courseModelRequestDb';
import type { CourseListItem } from '../lib/coursesDb';
import { fetchCurrentServingSession } from '../lib/servingSessionDb';
import { courseTodos, type Todo } from '../lib/todo';
import { fetchCourseTrainingRuns } from '../lib/trainingRunDb';
import { useCourses } from './useCourses';

/** The page is left open; what is on it should still be true. */
const REFRESH_MS = 60_000;

export interface TodoItem extends Todo {
  course: string;
}

/** What the server that gives Fine-Tuned answers says about itself. */
export type ServerState = 'ok' | 'down' | 'unknown';

export type TodoState =
  | { status: 'loading' }
  | { status: 'error' }
  | {
      status: 'ready';
      items: TodoItem[];
      /** Courses that could not be read, so the list may be missing something. */
      unread: string[];
      server: ServerState;
      /** The main model service. Null when it could not be asked about. */
      base: ModelReadiness['base'] | null;
      /** Set while the class is on the GPU. */
      gpu: { until: string | null } | null;
    };

const codeOf = ({ courseId, metadata }: CourseListItem) => formatCourseCode(metadata.name) || courseId;

async function readIndexed(courseId: string): Promise<number | null> {
  try {
    return (await fetchCourseChunks(courseId)).chunkCount;
  } catch (error) {
    if (error instanceof Error && 'status' in error && error.status === 404) {
      return null;
    }
    throw error;
  }
}

async function readCourse(course: CourseListItem, readiness: ModelReadiness | null): Promise<TodoItem[]> {
  const { courseId, metadata } = course;
  const servable = readiness?.service.ok
    ? (readiness.courses.find((one) => one.courseId === courseId)?.servableVersions ?? [])
    : null;
  const [seeds, registry, request, runs, indexed] = await Promise.all([
    listCourseSeeds(courseId),
    fetchCourseModel(courseId),
    fetchCourseModelRequest(courseId),
    fetchCourseTrainingRuns(courseId),
    readIndexed(courseId),
  ]);
  return courseTodos({
    courseId,
    metadata,
    questions: seeds.seeds ?? [],
    training: { registry, request, runs, servable },
    indexed,
  }).map((todo) => ({ ...todo, course: codeOf(course) }));
}

/** Everything that needs an administrator, across every course. */
export function useTodo() {
  const { state: courses, retry } = useCourses();
  const [state, setState] = useState<TodoState>({ status: 'loading' });
  const turn = useRef(0);
  const list = courses.status === 'ready' ? courses.courses : null;

  const load = useCallback(async (all: CourseListItem[]) => {
    const mine = ++turn.current;
    const readiness = await fetchModelReadiness().catch(() => null);
    const [read, session] = await Promise.all([
      Promise.allSettled(all.map((course) => readCourse(course, readiness))),
      readiness?.mode === 'gpu' ? fetchCurrentServingSession().catch(() => null) : null,
    ]);
    if (mine !== turn.current) {
      return;
    }
    setState({
      status: 'ready',
      items: read
        .flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
        .sort((a, b) => a.order - b.order || a.course.localeCompare(b.course)),
      unread: all.filter((_, index) => read[index]!.status === 'rejected').map(codeOf),
      server: !readiness ? 'unknown' : readiness.service.ok ? 'ok' : 'down',
      base: readiness?.base ?? null,
      gpu: readiness?.mode === 'gpu' ? { until: session?.expiresAt ?? null } : null,
    });
  }, []);

  useEffect(() => {
    if (!list) {
      return;
    }
    void load(list);
    const timer = setInterval(() => {
      if (!document.hidden) {
        void load(list);
      }
    }, REFRESH_MS);
    return () => {
      clearInterval(timer);
      turn.current += 1;
    };
  }, [list, load]);

  return { state: courses.status === 'error' ? ({ status: 'error' } as const) : state, retry };
}
