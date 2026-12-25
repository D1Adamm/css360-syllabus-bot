import { isValidCourseId } from './courseId';

/**
 * Resolve courseId from any course-scoped pathname.
 *
 * Matches the legacy `/course/{courseId}/...` shape as well as the role-scoped
 * `/student/course/...`, `/professor/course/...` and `/admin/courses/...`
 * trees, so shared chrome can find the active course during the migration.
 */
export function getCourseIdFromPathname(pathname: string): string | null {
  const match = pathname.match(
    /^(?:\/(?:student|professor)\/course|\/admin\/courses|\/course)\/([^/]+)/,
  );
  if (!match) {
    return null;
  }

  const courseId = match[1];
  return isValidCourseId(courseId) ? courseId : null;
}
