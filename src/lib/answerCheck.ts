import { getJson, sendJson } from './httpClient';

/** One question's answers, by approach, from the version in class and the new one. */
export interface CheckedQuestion {
  question: string;
  answers: Record<CheckedApproach, { current: string | null; new: string | null }>;
}

export type CheckedApproach = 'fineTuned' | 'fineTunedRag';

export interface AnswerCheck {
  /** none: nothing newer than the class has. idle: answers are missing and nobody is making them. */
  state: 'none' | 'idle' | 'running' | 'ready' | 'failed';
  /** Holding off while students are using the site. */
  waiting: boolean;
  problem: 'failed' | 'gpu_mode' | null;
  current: string | null;
  new: string | null;
  ready: number;
  total: number;
  maxQuestions: number;
  questions: CheckedQuestion[];
}

const path = (courseId: string) => `/courses/${encodeURIComponent(courseId)}/answer-check`;

export const fetchAnswerCheck = (courseId: string) =>
  getJson<AnswerCheck>(path(courseId), 'The answers could not be loaded.');

export const startAnswerCheck = (courseId: string) =>
  sendJson<AnswerCheck>('POST', `${path(courseId)}/start`, undefined, 'The answers could not be started.');

export const saveCheckQuestions = (courseId: string, questions: string[]) =>
  sendJson<AnswerCheck>('PUT', `${path(courseId)}/questions`, { questions }, 'The questions could not be saved.');
