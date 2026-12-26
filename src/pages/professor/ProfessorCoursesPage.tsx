import { useEffect, useState } from 'react';
import { CourseList } from '../../components/course/CourseList';
import { LinkButton } from '../../components/ui/Button';
import { ErrorState } from '../../components/ui/ErrorState';
import { useSession } from '../../context/SessionContext';
import { canStaffCourse, isAdmin, isParticipantOf } from '../../context/session';
import { useCourseExampleCounts } from '../../hooks/useCourseExampleCounts';
import { useCourses } from '../../hooks/useCourses';
import type { CourseListItem } from '../../lib/coursesDb';
import { syllabusLine } from '../../lib/courseHome';
import { professorCourseHomePath } from '../../lib/roleRoutes';

/**
 * "My courses only", remembered per signed-in administrator in this browser.
 *
 * Keyed by user id so one person's choice never applies to another account
 * signed in on the same machine. Storage can be unavailable (private windows,
 * blocked site data); the page then simply starts unchecked.
 */
export function mineOnlyStorageKey(userId: string): string {
  return `sml.professorCourses.mineOnly.${userId}`;
}

function readMineOnly(userId: string | undefined): boolean {
  if (!userId) {
    return false;
  }
  try {
    return window.localStorage.getItem(mineOnlyStorageKey(userId)) === '1';
  } catch {
    return false;
  }
}

function writeMineOnly(userId: string, value: boolean): void {
  try {
    if (value) {
      window.localStorage.setItem(mineOnlyStorageKey(userId), '1');
    } else {
      window.localStorage.removeItem(mineOnlyStorageKey(userId));
    }
  } catch {
    // A preference, not data: nothing to report.
  }
}

/** What the course waits for, if anything. Says nothing when that is not known. */
function Waiting({ courseId, metadata }: CourseListItem) {
  const state = useCourseExampleCounts(courseId);
  if (!['indexed', 'ready'].includes(metadata.syllabusStatus)) {
    return <span className="rows__end">{syllabusLine(metadata.syllabusStatus, null)}</span>;
  }
  const waiting = state.status === 'ready' ? state.counts.pending + state.counts.edited : 0;
  return waiting > 0 ? (
    <span className="rows__end">
      <b>{waiting}</b> to check
    </span>
  ) : null;
}

/** The courses somebody teaches, or for an admin every course. */
export function ProfessorCoursesPage() {
  const { state, retry } = useCourses();
  const { session } = useSession();
  const userId = session.user?.userId;
  // Admins reach every course; the list can be narrowed to the ones they
  // teach. A filter on what is shown, never on what they may open.
  const admin = isAdmin(session);
  const [mineOnly, setMineOnly] = useState(() => readMineOnly(userId));
  useEffect(() => {
    setMineOnly(readMineOnly(userId));
  }, [userId]);
  const assigned = new Set(session.user?.courseIds ?? []);
  const narrowed = admin && mineOnly;
  // The list endpoint also returns a course this browser joined with a class
  // code. Its staff pages are refused, so it does not belong here. Everything
  // else the backend listed is kept even if the cached session has not caught
  // up with a new membership yet: the course guard re-checks on the way in.
  const courses =
    state.status === 'ready'
      ? state.courses.filter(
          ({ courseId }) =>
            (!isParticipantOf(session, courseId) || canStaffCourse(session, courseId)) &&
            (!narrowed || assigned.has(courseId)),
        )
      : [];
  const none = state.status === 'ready' && courses.length === 0;

  return (
    <div className="page-narrow">
      <div className="page-top">
        <h1 className="ui-page-header__title">
          {none ? (narrowed ? 'You teach no course yet' : 'Create your first course') : 'Which course?'}
        </h1>
        <LinkButton to="/professor/courses/new" variant={none && !narrowed ? 'primary' : 'secondary'} iconLeft="add">
          Create course
        </LinkButton>
      </div>
      {none && (
        <p className="lead">
          {narrowed
            ? 'Untick “My courses only” to see all of them, or add yourself to a course on its Settings page.'
            : 'All it needs is a name and the syllabus.'}
        </p>
      )}

      {admin && (
        <label className="tick tick--plain">
          <input
            type="checkbox"
            checked={mineOnly}
            onChange={(event) => {
              setMineOnly(event.target.checked);
              if (userId) {
                writeMineOnly(userId, event.target.checked);
              }
            }}
          />
          <span>My courses only</span>
        </label>
      )}

      {state.status === 'loading' && (
        <p className="lead" role="status" data-loading>
          Loading your courses…
        </p>
      )}
      {state.status === 'error' && (
        <ErrorState
          title="Your courses could not be loaded"
          message="Nothing in them has changed. Try again in a moment."
          onRetry={retry}
        />
      )}
      {courses.length > 0 && (
        <CourseList courses={courses} to={professorCourseHomePath} end={(course) => <Waiting {...course} />} />
      )}
    </div>
  );
}
