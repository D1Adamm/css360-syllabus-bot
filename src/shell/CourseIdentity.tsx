import { formatCourseCode } from '../lib/courseLabels';

export interface CourseIdentityProps {
  /** Course code, e.g. "CSS 360". Absent until the record has been read. */
  name?: string;
  title?: string;
  term?: string;
  /** True while the course record is still being read. */
  loading?: boolean;
}

/**
 * Which course the pages below belong to.
 *
 * While the record loads this is a shape of the same size, never a stand-in
 * name: naming a course that is not the one being viewed is worse than a blank.
 */
export function CourseIdentity({ name, title, term, loading = false }: CourseIdentityProps) {
  if (loading) {
    return (
      <div className="menu-course" aria-hidden="true" data-testid="course-identity-skeleton">
        <span className="menu-course__skeleton" />
      </div>
    );
  }
  return (
    <div className="menu-course">
      <p className="menu-course__name">{formatCourseCode(name) || name || 'This course'}</p>
      {title && <p className="menu-course__detail">{title}</p>}
      {term && <p className="menu-course__detail">{term}</p>}
    </div>
  );
}
