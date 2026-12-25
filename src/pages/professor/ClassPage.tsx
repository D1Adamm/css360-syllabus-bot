import { Link } from 'react-router-dom';
import { JoinBoard } from '../../components/class/JoinBoard';
import { PrepareAnswers } from '../../components/class/PrepareAnswers';
import { LinkButton } from '../../components/ui/Button';
import { ErrorState } from '../../components/ui/ErrorState';
import { Icon } from '../../components/ui/Icon';
import { useCourseId } from '../../context/CourseContext';
import { useSession } from '../../context/SessionContext';
import { isAdmin } from '../../context/session';
import { useClassCode } from '../../hooks/useClassCode';
import { useClassroomPreparation } from '../../hooks/useClassroomPreparation';
import { useCourseMetadata } from '../../hooks/useCourseMetadata';
import { useModelCheck } from '../../hooks/useModelCheck';
import { classChecks } from '../../lib/classChecks';
import { formatCourseCode } from '../../lib/courseLabels';
import { professorCoursePath, studentCourseHomePath } from '../../lib/roleRoutes';
import { countWord } from '../../lib/todo';

/**
 * Everything for the class itself: is it ready, how students join, how many
 * are in, and answers prepared ahead. Students never see any of it.
 */
export function ClassPage() {
  const courseId = useCourseId();
  const { session } = useSession();
  const { state: course, metadata } = useCourseMetadata(courseId);
  const { state: code, refresh } = useClassCode(courseId, true);
  const classroom = useClassroomPreparation(courseId);
  const model = useModelCheck(courseId);

  const preparation = classroom.state.status === 'ready' ? classroom.state.preparation : null;
  const settled = ![course, code, classroom.state, model].some((one) => one.status === 'loading');
  const checks = classChecks({
    courseId,
    syllabus: metadata?.syllabusStatus ?? null,
    code: code.status === 'ready' ? (code.active?.code ?? '') : null,
    preparation,
    model: model.status === 'ready' ? model.check : null,
  });
  const open = checks.filter((check) => check.state === 'todo').length;
  const unknown = checks.some((check) => check.state === 'unknown');
  const name = formatCourseCode(metadata?.name) || 'This course';

  return (
    <div>
      <div className="page-top">
        <h1 className="ui-page-header__title">
          {!settled
            ? 'Class'
            : open > 0
              ? `${countWord(open)} ${open === 1 ? 'thing' : 'things'} to do before class`
              : unknown
                ? 'Not everything could be checked'
                : checks.some((check) => check.state === 'wait')
                  ? `${name} is getting ready for class`
                  : `${name} is ready for class`}
        </h1>
        <LinkButton
          iconLeft="person"
          to={isAdmin(session) ? studentCourseHomePath(courseId) : professorCoursePath(courseId, 'ask')}
        >
          View as student
        </LinkButton>
      </div>

      {settled && (
        <ul className="checks" aria-label="Ready for class">
          {checks.map((check) => (
            <li key={check.id} data-state={check.state}>
              <Icon name={check.state === 'done' ? 'success' : check.state === 'wait' ? 'activity' : 'warning'} size={20} />
              <span>{check.text}</span>
              {check.to && <Link to={check.to}>{check.action}</Link>}
            </li>
          ))}
        </ul>
      )}

      {code.status === 'ready' && (code.active || code.joined > 0) && (
        <p className="live" role="status">
          <b>{code.joined}</b> joined{code.ratings !== null && <>, <b>{code.ratings}</b> {code.ratings === 1 ? 'rating' : 'ratings'} in</>}
        </p>
      )}

      <div className="cards">
        {code.status === 'error' ? (
          <section className="card">
            <h2>How students join</h2>
            <ErrorState
              title="The class code could not be loaded"
              message="A code you already shared still works."
              onRetry={() => void refresh()}
            />
          </section>
        ) : code.status === 'loading' ? (
          <section className="card">
            <h2>How students join</h2>
            <p className="card__lead" role="status">
              Loading the class code…
            </p>
          </section>
        ) : (
          <JoinBoard courseId={courseId} active={code.active} onChanged={refresh} />
        )}
        <PrepareAnswers courseId={courseId} classroom={classroom} />
      </div>
    </div>
  );
}
