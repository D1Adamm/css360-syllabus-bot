import { CourseList } from '../../components/course/CourseList';
import { LinkButton } from '../../components/ui/Button';
import { ErrorState } from '../../components/ui/ErrorState';
import { useCourses } from '../../hooks/useCourses';
import { joinPath, studentCoursePath } from '../../lib/roleRoutes';

/**
 * The courses this browser remembers, and the way to join another.
 *
 * The backend lists only what this browser may open. Returning to `/` with a
 * single course skips this page (see `RoleLanding`); arriving here on purpose
 * always shows the list.
 */
export function StudentCoursesPage() {
  const { state, retry } = useCourses();
  const none = state.status === 'ready' && state.courses.length === 0;

  return (
    <div className="page-narrow">
      <h1 className="ui-page-header__title">{none ? 'Join your first course' : 'Which course?'}</h1>
      {none && <p className="lead">Your instructor has a class code for you.</p>}
      {state.status === 'loading' && (
        <p className="lead" role="status" data-loading>
          Loading your courses…
        </p>
      )}
      {state.status === 'error' && (
        <ErrorState
          title="Your courses could not be loaded"
          message="You are still in them. Try again in a moment."
          onRetry={retry}
        />
      )}
      {state.status === 'ready' && !none && (
        <CourseList courses={state.courses} to={(courseId) => studentCoursePath(courseId, 'compare')} />
      )}
      <p className="page-action">
        <LinkButton to={joinPath()} variant={none ? 'primary' : 'secondary'} iconLeft={none ? undefined : 'add'}>
          {none ? 'Enter a class code' : 'Join another course'}
        </LinkButton>
      </p>
    </div>
  );
}
