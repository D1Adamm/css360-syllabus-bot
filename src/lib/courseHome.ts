import { courseTodos, type CourseFacts, type Todo } from './todo';
import { describeTraining } from './courseTraining';
import { countExamples } from './exampleCounts';
import { versionNumber } from './courseTraining';
import { professorCoursePath } from './roleRoutes';
import { getStarterGeneration } from './starterSeedGeneration';
import type { PreparationStatus } from './classroomPreparation';
import type { SyllabusStatus } from '../types';

/** What a course needs next, in one sentence and one button. */
export interface NextStep {
  heading: string;
  detail?: string;
  action?: string;
  to?: string;
}

export interface CourseHomeFacts extends Omit<CourseFacts, 'indexed'> {
  course: string;
  admin: boolean;
  /** Null when they could not be read, so nothing is claimed about them. */
  hasCode: boolean | null;
  preparation: PreparationStatus | null;
}

const sentence = (todo: Todo) =>
  typeof todo.mark === 'number' ? `${todo.mark} ${todo.text}` : todo.text;

/** The one thing to do next. The same rules as the To do page, for one course. */
export function courseNextStep(facts: CourseHomeFacts): NextStep {
  const { courseId, metadata, questions, training, admin, hasCode, preparation, course } = facts;
  const { stage } = describeTraining({ ...training, questions });
  const todos = courseTodos({ ...facts, indexed: metadata.chunkCount || 1 })
    // Training that is under way is an admin's to move along.
    .filter((todo) => admin || !todo.id.endsWith(' model') || ['idle', 'failed'].includes(stage))
    .sort((a, b) => a.order - b.order);
  const first = todos[0];
  if (first) {
    const training = first.action === 'Train this course' && !admin;
    return { heading: sentence(first), action: training ? 'Ask for training' : first.action, to: first.to };
  }

  if (getStarterGeneration(metadata).state === 'generating') {
    return {
      heading: 'The first questions are being written from your syllabus',
      detail: 'This takes a few minutes. You can close the page, and they will be on Questions when they are done.',
    };
  }
  if (hasCode === false) {
    return {
      heading: 'Students need a class code to join',
      action: 'Create a class code',
      to: professorCoursePath(courseId, 'invite'),
    };
  }
  if (preparation?.enabled && !preparation.running && preparation.counts.readyAnswers === 0 && preparation.questions.length > 0) {
    return {
      heading: 'No answers are ready before class yet',
      detail: 'Prepared questions answer right away, so nobody waits in class.',
      action: 'Prepare answers',
      to: professorCoursePath(courseId, 'invite'),
    };
  }
  return { heading: `${course} is ready for class` };
}

export function syllabusLine(status: SyllabusStatus, fileName: string | null): string {
  switch (status) {
    case 'indexed':
    case 'ready':
      return fileName ? `The answers come from ${fileName}` : 'The syllabus is ready';
    case 'uploaded':
    case 'extracted':
    case 'processing':
      return 'The syllabus is being read';
    case 'upload_failed':
    case 'index_failed':
    case 'error':
      return 'The syllabus could not be read';
    default:
      return 'There is no syllabus yet';
  }
}

export function questionsLine(facts: Pick<CourseHomeFacts, 'questions' | 'metadata'>): string {
  const counts = countExamples(facts.questions);
  const waiting = counts.pending + counts.edited;
  const writing = getStarterGeneration(facts.metadata).state === 'generating';
  const parts = [`${counts.approved} approved`];
  if (waiting > 0) {
    parts.push(`${waiting} waiting`);
  }
  if (writing) {
    parts.push('more are being written');
  }
  return counts.total === 0 && !writing ? 'No questions yet' : parts.join(', ');
}

export function modelLine(training: CourseFacts['training']): string {
  const { inUse, ready, stage } = describeTraining({ ...training, questions: null });
  const next = {
    idle: '',
    failed: 'the last training did not finish',
    asked: 'training was asked for',
    waiting: 'training is set up',
    training: 'a new one is training',
    install: 'a new one is trained',
    give: 'a new one is trained',
  }[stage];
  if (!inUse) {
    if (ready) {
      return `Version ${versionNumber(ready.version)} is trained, but not in class yet`;
    }
    return next ? `No model yet, ${next.replace('a new one', 'the first one')}` : 'No model yet';
  }
  return `The class is using version ${versionNumber(inUse.version)}${next ? `, ${next}` : ''}`;
}
