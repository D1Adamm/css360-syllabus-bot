import { Link } from 'react-router-dom';
import { LinkButton } from '../../components/ui/Button';
import { ErrorState } from '../../components/ui/ErrorState';
import { Icon } from '../../components/ui/Icon';
import type { IconName } from '../../components/ui/icons';
import { useCourseId } from '../../context/CourseContext';
import { useSession } from '../../context/SessionContext';
import { isAdmin } from '../../context/session';
import { useClassCode } from '../../hooks/useClassCode';
import { useClassroomPreparation } from '../../hooks/useClassroomPreparation';
import { useCourseMetadata } from '../../hooks/useCourseMetadata';
import { useCourseTraining } from '../../hooks/useCourseTraining';
import { courseNextStep, modelLine, questionsLine, syllabusLine } from '../../lib/courseHome';
import { formatCourseCode } from '../../lib/courseLabels';
import { professorCoursePath, type ProfessorCourseSegment } from '../../lib/roleRoutes';

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
const UNKNOWN = 'Could not be checked just now';

/**
 * Where a course opens: the one thing to do next, and a line for each part of
 * the course that opens its page.
 */
export function CourseOverviewPage() {
  const courseId = useCourseId();
  const { session } = useSession();
  const admin = isAdmin(session);
  const { state: course, metadata, retry } = useCourseMetadata(courseId);
  const { state: training } = useCourseTraining(courseId, admin);
  const { state: classroom } = useClassroomPreparation(courseId);
  const { state: code } = useClassCode(courseId);

  if ([course, training, classroom, code].some((one) => one.status === 'loading')) {
    return (
      <p className="ui-text-muted" role="status" data-loading>
        Opening the course…
      </p>
    );
  }
  if (!metadata) {
    return (
      <ErrorState
        title="The course could not be loaded"
        message="Nothing in it has changed. Try again in a moment."
        onRetry={retry}
      />
    );
  }

  const facts = training.status === 'ready' ? training.facts : null;
  const questions = facts?.questions ?? null;
  const preparation = classroom.status === 'ready' ? classroom.preparation : null;
  const name = formatCourseCode(metadata.name) || 'This course';
  // Without the questions and the model nothing can be said about what is next.
  const next =
    facts && questions
      ? courseNextStep({
          courseId,
          metadata,
          questions,
          training: facts,
          admin,
          course: name,
          hasCode: code.status === 'ready' ? code.active !== null : null,
          preparation,
        })
      : { heading: name };

  const classLine =
    code.status !== 'ready'
      ? UNKNOWN
      : [
          code.active || code.joined > 0 ? `${plural(code.joined, 'student')} joined` : 'No class code yet',
          preparation && preparation.counts.selectedQuestions > 0
            ? `${plural(preparation.counts.fullyPreparedQuestions, 'question')} cached`
            : null,
        ]
          .filter(Boolean)
          .join(', ');

  const rows: { icon: IconName; label: string; line: string; page: ProfessorCourseSegment }[] = [
    {
      icon: 'questions',
      label: 'Questions',
      line: questions ? questionsLine({ questions, metadata }) : UNKNOWN,
      page: 'examples',
    },
    { icon: 'model', label: 'Model', line: facts ? modelLine(facts) : UNKNOWN, page: 'model' },
    { icon: 'students', label: 'Class', line: classLine, page: 'invite' },
    {
      icon: 'results',
      label: 'Results',
      line:
        code.status !== 'ready' || code.ratings === null
          ? UNKNOWN
          : code.ratings === 0
            ? 'No ratings yet'
            : `${plural(code.ratings, 'rating')} from students`,
      page: 'results',
    },
    {
      icon: 'syllabus',
      label: 'Syllabus',
      line: syllabusLine(metadata.syllabusStatus, metadata.syllabusFileName),
      page: 'syllabus',
    },
  ];

  return (
    <div>
      <h1 className="ui-page-header__title">{next.heading}</h1>
      {next.detail && <p className="lead">{next.detail}</p>}
      {next.to && (
        <p className="page-action">
          <LinkButton variant="primary" size="lg" to={next.to}>
            {next.action}
          </LinkButton>
        </p>
      )}
      <ul className="rows" aria-label={`Parts of ${name}`}>
        {rows.map(({ icon, label, line, page }) => (
          <li key={label}>
            <Link to={professorCoursePath(courseId, page)}>
              <span className="rows__mark" aria-hidden="true">
                <Icon name={icon} size={22} />
              </span>
              <span className="rows__text">
                <b>{label}</b>
                <span>{line}</span>
              </span>
              <Icon name="next" size={20} />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
