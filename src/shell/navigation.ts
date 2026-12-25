import type { IconName } from '../components/ui/icons';
import type { Role } from '../context/role';
import {
  professorCourseHomePath,
  professorCoursePath,
  studentCoursePath,
} from '../lib/roleRoutes';

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  /** Match this path exactly rather than as a prefix. */
  end?: boolean;
  /** Other paths that belong to this item, so it stays marked on them. */
  also?: string[];
}

/** The pages that are not about one course. Everyone's first entry is their start page. */
export function topNavItems(role: Role): NavItem[] {
  if (role === 'student') {
    return [{ to: '/student', label: 'Your courses', icon: 'reading', end: true }];
  }
  if (role === 'professor') {
    return [{ to: '/professor/courses', label: 'Your courses', icon: 'reading' }];
  }
  return [
    { to: '/admin', label: 'To do', icon: 'todo', end: true },
    { to: '/professor/courses', label: 'Courses', icon: 'reading', also: ['/admin/courses'] },
    { to: '/admin/people', label: 'People', icon: 'person' },
    { to: '/admin/audit', label: 'Activity', icon: 'activity' },
  ];
}

/**
 * The pages of one course. Professors and administrators get the same ones:
 * what differs between them is on the pages, not in the menu.
 */
export function courseNavItems(role: Role, courseId: string): NavItem[] {
  if (role === 'student') {
    return [
      { to: studentCoursePath(courseId, 'compare'), label: 'Ask and rate', icon: 'ask' },
      {
        to: studentCoursePath(courseId, 'contribute'),
        label: 'Add a question',
        icon: 'contribute',
      },
    ];
  }
  return [
    // Exact match: the home path is a prefix of every other course page.
    { to: professorCourseHomePath(courseId), label: 'Home', icon: 'home', end: true },
    { to: professorCoursePath(courseId, 'examples'), label: 'Questions', icon: 'questions' },
    { to: professorCoursePath(courseId, 'model'), label: 'Model', icon: 'model' },
    {
      to: professorCoursePath(courseId, 'invite'),
      label: 'Class',
      icon: 'students',
      also: [professorCoursePath(courseId, 'prepare'), professorCoursePath(courseId, 'ask')],
    },
    { to: professorCoursePath(courseId, 'results'), label: 'Results', icon: 'results' },
    { to: professorCoursePath(courseId, 'syllabus'), label: 'Settings', icon: 'settings' },
  ];
}

export function isCurrent(item: NavItem, pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '') || '/';
  const under = (to: string) => path === to || path.startsWith(`${to}/`);
  if (item.end ? path === item.to : under(item.to)) {
    return true;
  }
  return (item.also ?? []).some(under);
}
