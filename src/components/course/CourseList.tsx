import { Link } from 'react-router-dom';
import { formatCourseCode } from '../../lib/courseLabels';
import type { CourseListItem } from '../../lib/coursesDb';
import { Icon } from '../ui/Icon';

/** Courses to open, one row each. The whole row is the link. */
export function CourseList({
  courses,
  to,
  end,
}: {
  courses: CourseListItem[];
  to: (courseId: string) => string;
  /** What to say at the end of a row. */
  end?: (course: CourseListItem) => React.ReactNode;
}) {
  return (
    <ul className="rows" aria-label="Courses">
      {courses.map((course) => {
        const { courseId, metadata } = course;
        return (
          <li key={courseId}>
            <Link to={to(courseId)}>
              <span className="rows__text">
                <b>{formatCourseCode(metadata.name) || courseId}</b>
                <span>{[metadata.title, metadata.term].filter(Boolean).join(', ')}</span>
              </span>
              {end?.(course)}
              <Icon name="next" size={20} />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
