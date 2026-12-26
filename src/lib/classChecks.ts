import { nothingCached, type ModelCheck, type PreparationStatus } from './classroomPreparation';
import { versionNumber } from './courseTraining';
import { professorCoursePath } from './roleRoutes';
import type { SyllabusStatus } from '../types';

export interface ClassCheck {
  id: 'syllabus' | 'code' | 'answers' | 'model';
  /** `wait` gets done by itself. `unknown` could not be read. */
  state: 'done' | 'todo' | 'wait' | 'unknown';
  text: string;
  action?: string;
  to?: string;
}

const READY: SyllabusStatus[] = ['indexed', 'ready'];
const READING: SyllabusStatus[] = ['uploaded', 'extracted', 'processing'];

/** What has to be in place before students arrive. Null facts are "not known". */
export function classChecks({
  courseId,
  syllabus,
  code,
  preparation,
  model,
}: {
  courseId: string;
  syllabus: SyllabusStatus | null;
  /** The code, '' when there is none. */
  code: string | null;
  preparation: PreparationStatus | null;
  model: ModelCheck | null;
}): ClassCheck[] {
  const unknown = (id: ClassCheck['id'], what: string): ClassCheck => ({
    id,
    state: 'unknown',
    text: `${what} could not be checked just now`,
  });

  const syllabusCheck = (): ClassCheck => {
    if (!syllabus) {
      return unknown('syllabus', 'The syllabus');
    }
    if (READY.includes(syllabus)) {
      return { id: 'syllabus', state: 'done', text: 'The syllabus is ready' };
    }
    if (READING.includes(syllabus)) {
      return { id: 'syllabus', state: 'wait', text: 'The syllabus is being read' };
    }
    return {
      id: 'syllabus',
      state: 'todo',
      text: ['none', 'not_uploaded'].includes(syllabus)
        ? 'There is no syllabus yet'
        : 'The syllabus could not be read, so no answer can use it',
      action: 'Upload syllabus',
      to: professorCoursePath(courseId, 'syllabus'),
    };
  };

  const answersCheck = (): ClassCheck => {
    if (!preparation) {
      return unknown('answers', 'The cached answers');
    }
    const { counts } = preparation;
    if (preparation.running) {
      return {
        id: 'answers',
        state: 'wait',
        text: `Answers are being cached, ${counts.readyAnswers} of ${counts.expectedAnswers} done`,
      };
    }
    if (!preparation.enabled) {
      return { id: 'answers', state: 'wait', text: 'Caching is switched off on this server' };
    }
    const { fullyPreparedQuestions: ready, selectedQuestions: chosen } = counts;
    if (chosen > 0 && ready >= chosen) {
      return {
        id: 'answers',
        state: 'done',
        text: `The answers to ${ready === 1 ? '1 question' : `${ready} questions`} are cached`,
      };
    }
    return {
      id: 'answers',
      state: 'todo',
      text: ready > 0 ? `The answers to ${ready} of ${chosen} chosen questions are cached` : nothingCached(preparation),
    };
  };

  const modelCheck = (): ClassCheck => {
    if (!model) {
      return unknown('model', 'The course model');
    }
    const to = professorCoursePath(courseId, 'model');
    if (!model.version) {
      return { id: 'model', state: 'todo', text: 'There is no course model yet', action: 'Open Model', to };
    }
    return model.answering
      ? { id: 'model', state: 'done', text: `Version ${versionNumber(model.version)} of the course model is answering` }
      : {
          id: 'model',
          state: 'todo',
          text: 'The Fine-Tuned answers are not working right now. An admin has to look at the class server',
          action: 'Open Model',
          to,
        };
  };

  return [
    syllabusCheck(),
    code === null
      ? unknown('code', 'The class code')
      : code
        ? { id: 'code', state: 'done', text: `Students can join with ${code}` }
        : { id: 'code', state: 'todo', text: 'There is no class code yet' },
    answersCheck(),
    modelCheck(),
  ];
}
