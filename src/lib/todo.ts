import type { IconName } from '../components/ui/icons';
import type { CourseSeedReviewRecord } from './api';
import { describeTraining, versionNumber, type TrainingFacts } from './courseTraining';
import { countExamples } from './exampleCounts';
import { professorCoursePath } from './roleRoutes';
import { getStarterGeneration } from './starterSeedGeneration';
import type { CourseMetadata } from '../types';

/** One thing somebody has to do, and where to do it. */
export interface Todo {
  id: string;
  /** A count is shown as the number itself. */
  mark: number | IconName;
  text: string;
  action: string;
  to: string;
  /** Lower comes first. */
  order: number;
  /** The class is missing something until this is done. */
  fault?: boolean;
}

export interface CourseFacts {
  courseId: string;
  metadata: CourseMetadata;
  questions: CourseSeedReviewRecord[];
  training: Pick<TrainingFacts, 'registry' | 'request' | 'runs' | 'servable'>;
  /** Passages in the file answers are read from. Null when there is no such file. */
  indexed: number | null;
}

const NO_SYLLABUS = ['none', 'not_uploaded'];
const READABLE = ['indexed', 'ready'];
const BROKEN = ['upload_failed', 'index_failed', 'error'];

/** Everything one course needs from somebody. Nothing when it needs nothing. */
export function courseTodos(course: CourseFacts, now = new Date()): Todo[] {
  const { courseId, metadata, questions, training, indexed } = course;
  const list: Todo[] = [];
  const add = (
    order: number,
    name: string,
    page: 'examples' | 'model' | 'syllabus',
    item: Pick<Todo, 'mark' | 'text' | 'action' | 'fault'>,
  ) => list.push({ id: `${courseId} ${name}`, to: professorCoursePath(courseId, page), order, ...item });

  const view = describeTraining({ ...training, questions, now });

  if (view.inUse && training.servable && !training.servable.includes(view.inUse.version)) {
    add(0, 'not-served', 'model', {
      mark: 'warning',
      text: `The class server does not have version ${versionNumber(view.inUse.version)} loaded, so the Fine-Tuned answers fail`,
      action: 'Open Model',
      fault: true,
    });
  }

  if (NO_SYLLABUS.includes(metadata.syllabusStatus)) {
    add(8, 'syllabus', 'syllabus', { mark: 'syllabus', text: 'There is no syllabus yet', action: 'Upload syllabus' });
  } else if (BROKEN.includes(metadata.syllabusStatus)) {
    add(1, 'syllabus', 'syllabus', {
      mark: 'warning',
      text: 'The syllabus could not be read, so no answer can use it',
      action: 'Upload it again',
      fault: true,
    });
  } else if (READABLE.includes(metadata.syllabusStatus) && !indexed) {
    add(1, 'syllabus', 'syllabus', {
      mark: 'warning',
      text: 'The syllabus is saved, but the answers cannot read it',
      action: 'Upload it again',
      fault: true,
    });
  }

  if (getStarterGeneration(metadata).state === 'failed') {
    add(7, 'starter', 'examples', {
      mark: 'questions',
      text: 'Writing the first questions from the syllabus did not finish',
      action: 'Open Questions',
    });
  }

  const counts = countExamples(questions);
  const waiting = counts.pending + counts.edited;
  if (waiting > 0) {
    add(5, 'questions', 'examples', {
      mark: waiting,
      text: waiting === 1 ? 'question is waiting for approval' : 'questions are waiting for approval',
      action: waiting === 1 ? 'Review question' : 'Review questions',
    });
  }

  const model = (order: number, text: string, action = 'Open Model') =>
    add(order, 'model', 'model', { mark: 'model', text, action });
  const version = view.ready ? versionNumber(view.ready.version) : '';
  switch (view.stage) {
    case 'give':
      model(2, `Version ${version} of the course model is ready for the class`, 'Give to class');
      break;
    case 'install':
      model(3, `Version ${version} of the course model is trained and on its way to the class server`);
      break;
    case 'waiting':
      model(
        3,
        view.startOver
          ? 'The training that was set up can no longer start'
          : 'Training is ready to be started on the training computer',
      );
      break;
    case 'training':
      if (view.startOver) {
        model(3, 'Nothing has been heard from the training for hours');
      }
      break;
    case 'asked':
      model(
        4,
        training.request?.status === 'requested'
          ? 'Training was asked for'
          : 'Training was prepared but not started',
        'Train this course',
      );
      break;
    case 'failed':
      model(4, 'The last training did not finish');
      break;
    default:
      if (view.fresh && view.missing === 0) {
        add(6, 'model', 'model', {
          mark: view.fresh,
          text: `approved ${view.fresh === 1 ? 'question is' : 'questions are'} not in the course model yet`,
          action: 'Train this course',
        });
      }
  }
  return list;
}

const WORDS = ['Nothing', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

/** "Three", for the start of a heading. */
export const countWord = (count: number): string => WORDS[count] ?? String(count);

export function todoHeading(count: number): string {
  if (count === 0) {
    return 'Nothing needs you right now';
  }
  return count === 1 ? 'One thing needs you' : `${countWord(count)} things need you`;
}
