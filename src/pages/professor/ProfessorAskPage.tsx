import { Answers } from '../../components/ask/Answers';
import { AskBox } from '../../components/ask/AskBox';
import { QuestionHeading } from '../../components/ask/QuestionHeading';
import { useCourseId } from '../../context/CourseContext';
import { useSession } from '../../context/SessionContext';
import { isAdmin } from '../../context/session';
import { useQuestionSuggestions } from '../../hooks/useQuestionSuggestions';
import { useStaffComparison } from '../../hooks/useStaffComparison';

/**
 * Try the course model: a course's staff asking the four approaches themselves.
 *
 * The student page's question box and answers, inside the staff course area. No
 * class code and no participant session: the generation routes admit course
 * staff directly, and they write nothing. There is no rating, and the
 * comparison is never stored, so a staff question cannot reach the course's
 * questions or results.
 */
export function ProfessorAskPage() {
  const courseId = useCourseId();
  const { session } = useSession();
  const suggestions = useQuestionSuggestions(courseId);
  const { states, question, isRunning, line, ask } = useStaffComparison(
    courseId,
    isAdmin(session) ? 'admin' : 'professor',
    session.user?.userId ?? '',
  );

  return (
    <div>
      <QuestionHeading question={question} />
      <p className="lead">Only you see this. Your questions and the answers are not saved.</p>
      <AskBox
        asked={question}
        suggestions={suggestions.questions}
        suggestionsLoading={suggestions.loading}
        ready={suggestions.instant}
        isRunning={isRunning}
        onAsk={ask}
      />
      {question && <Answers states={states} line={line} />}
    </div>
  );
}
