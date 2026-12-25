/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

const subscribeToCoursesMock = vi.fn();
const subscribeToCourseMetadataMock = vi.fn();

vi.mock('./lib/coursesDb', async () => {
  const actual = await vi.importActual<typeof import('./lib/coursesDb')>(
    './lib/coursesDb',
  );
  return {
    ...actual,
    subscribeToCourses: (...args: unknown[]) => subscribeToCoursesMock(...args),
    subscribeToCourseMetadata: (...args: unknown[]) =>
      subscribeToCourseMetadataMock(...args),
  };
});

vi.mock('./lib/api', async () => {
  const actual = await vi.importActual<typeof import('./lib/api')>('./lib/api');
  return {
    ...actual,
    fetchCourseSyllabusText: vi.fn().mockResolvedValue({
      courseId: 'css360-default',
      text: 'Syllabus body',
      characterCount: 13,
    }),
    listCourseSeeds: vi.fn().mockResolvedValue({
      courseId: 'css360-default',
      count: 0,
      seeds: [],
    }),
    getApprovedExportStatus: vi.fn().mockResolvedValue({
      courseId: 'css360-default',
      exists: false,
      exportPath: '',
      exampleCount: 0,
      sourceFile: '',
    }),
  };
});

// Classroom preparation is read from the backend; here it answers with a
// fixed, partly prepared course so the routes can be exercised without one.
vi.mock('./lib/classroomPreparation', async () => {
  const actual = await vi.importActual<typeof import('./lib/classroomPreparation')>(
    './lib/classroomPreparation',
  );
  const { eightyOfOneTwenty } = await vi.importActual<typeof import('./test/preparationFixtures')>(
    './test/preparationFixtures',
  );
  return {
    ...actual,
    fetchPreparationStatus: vi.fn(async (courseId: string) => eightyOfOneTwenty({ courseId })),
  };
});

vi.mock('./hooks/useSeedExamples', () => ({
  useSeedExamples: () => ({
    seeds: [],
    loading: false,
    error: null,
    saving: false,
    addSeed: vi.fn(),
    deleteSeed: vi.fn(),
  }),
}));

vi.mock('./hooks/useEvaluations', () => ({
  useEvaluations: () => ({
    evaluations: [],
    loading: false,
    error: null,
    saving: false,
    saveError: null,
    addEvaluation: vi.fn(),
    deleteEvaluation: vi.fn(),
    clearSaveError: vi.fn(),
  }),
}));

vi.mock('./hooks/useCourseActivity', () => ({
  useCourseActivity: () => ({
    status: 'ready',
    activity: { courseId: 'css360-default', contributedQuestions: 0, evaluations: 0 },
  }),
}));

// What `/api/auth/session` answers: whoever the test signed in as. A guard
// re-reads it before refusing, and the backend would say the same thing.
const backendSession = vi.hoisted(() => ({
  current: { user: null, participants: [] } as unknown,
}));

vi.mock('./lib/authApi', async () => {
  const actual = await vi.importActual<typeof import('./lib/authApi')>('./lib/authApi');
  return {
    ...actual,
    fetchSession: vi.fn(async () => backendSession.current),
    logout: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('./lib/inviteApi', async () => {
  const actual = await vi.importActual<typeof import('./lib/inviteApi')>('./lib/inviteApi');
  return {
    ...actual,
    listStudentInvites: vi.fn().mockResolvedValue({ courseId: 'x', count: 0, invites: [] }),
  };
});

vi.mock('./lib/adminPeopleApi', async () => {
  const actual = await vi.importActual<typeof import('./lib/adminPeopleApi')>(
    './lib/adminPeopleApi',
  );
  return {
    ...actual,
    listUsers: vi.fn().mockResolvedValue({ count: 0, users: [] }),
    listInvitations: vi.fn().mockResolvedValue({ count: 0, invitations: [] }),
    listAudit: vi.fn().mockResolvedValue({ count: 0, actions: [] }),
  };
});

import { AppRoutes } from './App';
import { fetchSession } from './lib/authApi';
import { ComparisonRunProvider } from './context/ComparisonRunContext';
import { SessionProvider, type Session } from './context/SessionContext';

const COURSE = 'css360-default';
const OTHER = 'other-course';

/**
 * The sessions the backend could report. `student` is an anonymous
 * participant of the default course; `professor` holds a membership in it;
 * `admin` holds none and needs none.
 */
const SESSIONS: Record<'anonymous' | 'student' | 'professor' | 'admin', Session> = {
  anonymous: { user: null, participants: [] },
  student: { user: null, participants: [{ courseId: COURSE }] },
  professor: {
    user: {
      userId: 'u-prof',
      email: 'prof@uw.edu',
      displayName: 'Prof Example',
      role: 'professor',
      courseIds: [COURSE],
    },
    participants: [],
  },
  admin: {
    user: {
      userId: 'u-admin',
      email: 'admin@uw.edu',
      displayName: 'Admin Example',
      role: 'admin',
      courseIds: [],
    },
    participants: [],
  },
};

type Who = keyof typeof SESSIONS;

function LocationProbe() {
  const location = useLocation();
  return (
    <div data-testid="location">{`${location.pathname}${location.search}`}</div>
  );
}

function renderAt(path: string, who: Who = 'student') {
  backendSession.current = SESSIONS[who];
  return render(
    <MemoryRouter initialEntries={[path]}>
      <SessionProvider initialSession={SESSIONS[who]}>
        <ComparisonRunProvider>
          <LocationProbe />
          <AppRoutes />
        </ComparisonRunProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  subscribeToCoursesMock.mockReset();
  subscribeToCoursesMock.mockImplementation((onData: (value: unknown[]) => void) => {
    onData([]);
    return () => {};
  });

  subscribeToCourseMetadataMock.mockReset();
  subscribeToCourseMetadataMock.mockImplementation(
    (_courseId: string, onData: (value: unknown) => void) => {
      onData({
        name: 'CSS 360',
        title: 'Software Engineering',
        term: 'Winter 2026',
        instructorName: '',
        createdAt: '2026-01-01T00:00:00.000Z',
        syllabusStatus: 'indexed',
        syllabusFileName: 'syllabus.pdf',
        syllabusType: 'pdf',
        chunkCount: 12,
      });
      return () => {};
    },
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function courseMetadata(name: string) {
  return {
    name,
    title: 'Course',
    term: 'Fall 2026',
    instructorName: '',
    createdAt: '2026-09-01T00:00:00.000Z',
    syllabusStatus: 'indexed',
    syllabusFileName: 'syllabus.pdf',
    syllabusType: 'pdf',
    chunkCount: 12,
  };
}

async function expectLocation(view: ReturnType<typeof render>, expected: string) {
  await waitFor(() => {
    expect(view.getByTestId('location')).toHaveTextContent(expected);
  });
}

describe('landing', () => {
  it('sends each session to its own home from the root route', async () => {
    // One remembered course: straight back into it.
    const student = renderAt('/', 'student');
    await expectLocation(student, `/student/course/${COURSE}`);
    cleanup();

    const professor = renderAt('/', 'professor');
    await expectLocation(professor, '/professor/courses');
    cleanup();

    const admin = renderAt('/', 'admin');
    await expectLocation(admin, '/admin');
  });

  it('sends a browser with several courses to its course list, never into one of them', async () => {
    backendSession.current = {
      user: null,
      participants: [{ courseId: COURSE }, { courseId: OTHER }],
    };
    subscribeToCoursesMock.mockImplementation((onData: (value: unknown[]) => void) => {
      onData([
        { courseId: COURSE, metadata: { ...courseMetadata('CSS 360') } },
        { courseId: OTHER, metadata: { ...courseMetadata('CSS 350') } },
      ]);
      return () => {};
    });
    const view = render(
      <MemoryRouter initialEntries={['/']}>
        <SessionProvider
          initialSession={{ user: null, participants: [{ courseId: COURSE }, { courseId: OTHER }] }}
        >
          <ComparisonRunProvider>
            <LocationProbe />
            <AppRoutes />
          </ComparisonRunProvider>
        </SessionProvider>
      </MemoryRouter>,
    );
    const list = await view.findByRole('list', { name: 'Your courses' });
    expect(view.getByTestId('location')).toHaveTextContent(/^\/student$/);
    expect(within(list).getByText('CSS 360')).toBeInTheDocument();
    expect(within(list).getByText('CSS 350')).toBeInTheDocument();
    expect(view.getByRole('link', { name: /Join another course/ })).toHaveAttribute(
      'href',
      '/join',
    );
  });

  it('shows a one-course student the list when they ask for it', async () => {
    subscribeToCoursesMock.mockImplementation((onData: (value: unknown[]) => void) => {
      onData([{ courseId: COURSE, metadata: { ...courseMetadata('CSS 360') } }]);
      return () => {};
    });
    const view = renderAt('/student', 'student');
    await view.findByRole('list', { name: 'Your courses' });
    expect(view.getByTestId('location')).toHaveTextContent(/^\/student$/);
    expect(view.getByRole('link', { name: /Join another course/ })).toBeInTheDocument();
  });

  it('sends a new browser to the join page, with a way to staff sign-in', async () => {
    const view = renderAt('/', 'anonymous');
    await expectLocation(view, '/join');
    expect(await view.findByRole('link', { name: 'Staff sign-in' })).toHaveAttribute('href', '/login');
  });
});

describe('student course pages', () => {
  it.each(['', '/syllabus', '/evaluate'])('open Ask and rate at the old address "%s"', async (old) => {
    const view = renderAt(`/student/course/${COURSE}${old}`, 'student');
    await waitFor(() =>
      expect(view.getByTestId('location')).toHaveTextContent(new RegExp(`^/student/course/${COURSE}/compare$`)),
    );
    expect(await view.findByRole('heading', { level: 1, name: 'Ask anything about this course' })).toBeInTheDocument();
  });
});

describe('route guards', () => {
  it('re-reads a stale session once before refusing, and admits a newly granted course', async () => {
    const stale = SESSIONS.professor;
    // An administrator granted OTHER after this browser read its session.
    backendSession.current = {
      ...stale,
      user: { ...stale.user!, courseIds: [...stale.user!.courseIds, OTHER] },
    };
    vi.mocked(fetchSession).mockClear();
    const view = render(
      <MemoryRouter initialEntries={[`/professor/course/${OTHER}`]}>
        <SessionProvider initialSession={stale}>
          <ComparisonRunProvider>
            <LocationProbe />
            <AppRoutes />
          </ComparisonRunProvider>
        </SessionProvider>
      </MemoryRouter>,
    );

    await expectLocation(view, `/professor/course/${OTHER}`);
    expect(fetchSession).toHaveBeenCalledTimes(1);
  });

  it('refuses after one re-read when the backend agrees, and never re-reads an allowed page', async () => {
    vi.mocked(fetchSession).mockClear();
    const unassigned = renderAt(`/professor/course/${OTHER}`, 'professor');
    await expectLocation(unassigned, '/forbidden');
    expect(fetchSession).toHaveBeenCalledTimes(1);
    cleanup();

    vi.mocked(fetchSession).mockClear();
    const assigned = renderAt(`/professor/course/${COURSE}`, 'professor');
    await expectLocation(assigned, `/professor/course/${COURSE}`);
    expect(fetchSession).not.toHaveBeenCalled();
  });

  it('sends an anonymous visitor on a student course page to the join page', async () => {
    const view = renderAt(`/student/course/${COURSE}/compare`, 'anonymous');
    await expectLocation(view, '/join');
  });

  it('lets a participant into the course they joined and not another', async () => {
    const own = renderAt(`/student/course/${COURSE}/compare`, 'student');
    await expectLocation(own, `/student/course/${COURSE}/compare`);
    expect(await own.findAllByText('CSS 360')).not.toHaveLength(0);
    cleanup();

    const other = renderAt(`/student/course/${OTHER}`, 'student');
    await expectLocation(other, '/forbidden');
  });

  it('sends a participant deep-linking into the professor area to sign in', async () => {
    const view = renderAt('/professor/courses', 'student');
    await expectLocation(view, '/login');
  });

  it('lets a professor into an assigned course and refuses an unassigned one', async () => {
    const assigned = renderAt(`/professor/course/${COURSE}`, 'professor');
    await expectLocation(assigned, `/professor/course/${COURSE}`);
    cleanup();

    const unassigned = renderAt(`/professor/course/${OTHER}`, 'professor');
    await expectLocation(unassigned, '/forbidden');
  });

  it('refuses a professor in the admin area and admits an administrator', async () => {
    const professor = renderAt('/admin', 'professor');
    await expectLocation(professor, '/forbidden');
    cleanup();

    const admin = renderAt('/admin', 'admin');
    await expectLocation(admin, '/admin');
    cleanup();

    const anyCourse = renderAt(`/admin/courses/${OTHER}`, 'admin');
    await expectLocation(anyCourse, `/admin/courses/${OTHER}`);
  });

  it('sends an anonymous visitor in the admin area to sign in', async () => {
    const view = renderAt('/admin/people', 'anonymous');
    await expectLocation(view, '/login');
  });

  it('gives administrators and professors the same Questions page', async () => {
    for (const old of ['review', 'examples']) {
      const admin = renderAt(`/admin/courses/${OTHER}/${old}`, 'admin');
      await expectLocation(admin, `/professor/course/${OTHER}/examples`);
      expect(await admin.findByRole('group', { name: /which questions/i })).toBeInTheDocument();
      cleanup();
    }
    const professor = renderAt(`/admin/courses/${COURSE}/review`, 'professor');
    await expectLocation(professor, '/forbidden');
  });

  it('mounts the same Classroom answers page for a professor and an administrator', async () => {
    const professor = renderAt(`/professor/course/${COURSE}/prepare`, 'professor');
    await expectLocation(professor, `/professor/course/${COURSE}/prepare`);
    expect(await professor.findByRole('heading', { name: 'Classroom answers' })).toBeInTheDocument();
    expect(await professor.findByText('Partially ready')).toBeInTheDocument();
    expect(professor.getByRole('link', { name: 'Back to course' })).toHaveAttribute(
      'href',
      `/professor/course/${COURSE}`,
    );
    cleanup();

    // An administrator reaches it for any course, from the admin tree.
    const admin = renderAt(`/admin/courses/${OTHER}/prepare`, 'admin');
    await expectLocation(admin, `/admin/courses/${OTHER}/prepare`);
    expect(await admin.findByRole('heading', { name: 'Classroom answers' })).toBeInTheDocument();
    expect(await admin.findByRole('button', { name: 'Prepare remaining answers' })).toBeInTheDocument();
    expect(admin.getByRole('link', { name: 'Back to course' })).toHaveAttribute(
      'href',
      `/admin/courses/${OTHER}`,
    );
    cleanup();

    // A professor has no admin route, and no way into another instructor's course.
    const wrongTree = renderAt(`/admin/courses/${COURSE}/prepare`, 'professor');
    await expectLocation(wrongTree, '/forbidden');
    cleanup();
    const wrongCourse = renderAt(`/professor/course/${OTHER}/prepare`, 'professor');
    await expectLocation(wrongCourse, '/forbidden');
  });

  it('reaches Classroom answers from the course overview and from the admin course page', async () => {
    const professor = renderAt(`/professor/course/${COURSE}`, 'professor');
    const row = (await professor.findByText('Classroom answers')).closest('.overview__row') as HTMLElement;
    expect(await within(row).findByText('Partially ready')).toBeInTheDocument();
    expect(within(row).getByText(/20 of 30 questions ready/)).toBeInTheDocument();
    fireEvent.click(within(row).getByRole('link', { name: 'Manage' }));
    await expectLocation(professor, `/professor/course/${COURSE}/prepare`);
    cleanup();

    const admin = renderAt(`/admin/courses/${OTHER}`, 'admin');
    const adminRow = (await admin.findByText('Classroom answers')).closest('.admin-row') as HTMLElement;
    expect(await within(adminRow).findByText('Partially ready')).toBeInTheDocument();
    fireEvent.click(within(adminRow).getByRole('link', { name: 'Manage preparation' }));
    await expectLocation(admin, `/admin/courses/${OTHER}/prepare`);
  });

  it('does not add Classroom answers to the course navigation or to any student page', async () => {
    const professor = renderAt(`/professor/course/${COURSE}`, 'professor');
    await professor.findByText('Classroom answers');
    const navigation = professor.getAllByRole('navigation');
    for (const nav of navigation) {
      expect(within(nav).queryByRole('link', { name: /Classroom answers|Prepare/ })).toBeNull();
    }
    cleanup();

    // A student has no preparation page: the path falls back to their course home.
    const student = renderAt(`/student/course/${COURSE}/prepare`, 'student');
    await expectLocation(student, `/student/course/${COURSE}`);
    expect(student.queryByRole('heading', { name: 'Classroom answers' })).toBeNull();
  });

  it('lets a professor walk the student flow of their own course', async () => {
    const view = renderAt(`/student/course/${COURSE}/compare`, 'professor');
    await expectLocation(view, `/student/course/${COURSE}/compare`);
  });
});

describe('administrator preview of the student pages', () => {
  const BANNER = /You are looking at this as a student/;

  it('starts from the admin course page and opens that course\'s Compare page', async () => {
    const view = renderAt(`/admin/courses/${OTHER}`, 'admin');
    expect(
      await view.findByRole('link', { name: 'Preview Student Experience' }),
    ).toHaveAttribute('href', `/student/course/${OTHER}/compare`);
  });

  it('tells an administrator on any course that nothing is saved, with a way back', async () => {
    const view = renderAt(`/student/course/${OTHER}/compare`, 'admin');
    expect(await view.findByText(BANNER)).toHaveTextContent('Nothing you send is saved.');
    expect(view.getByRole('link', { name: 'Back to the course' })).toHaveAttribute('href', `/professor/course/${OTHER}`);
    // The page beneath is the student page, not a copy of it.
    expect(view.getByRole('heading', { level: 1, name: 'Ask anything about this course' })).toBeInTheDocument();
  });

  it('says nothing to a participant or outside the student pages, and promises a professor nothing about saving', async () => {
    const student = renderAt(`/student/course/${COURSE}/compare`, 'student');
    await expectLocation(student, `/student/course/${COURSE}/compare`);
    expect(student.queryByText(BANNER)).toBeNull();
    cleanup();

    const professor = renderAt(`/student/course/${COURSE}/compare`, 'professor');
    expect(await professor.findByText(BANNER)).not.toHaveTextContent('Nothing you send is saved.');
    cleanup();

    const adminElsewhere = renderAt(`/admin/courses/${COURSE}`, 'admin');
    await expectLocation(adminElsewhere, `/admin/courses/${COURSE}`);
    expect(adminElsewhere.queryByText(BANNER)).toBeNull();
  });

  it('still sends an anonymous visitor to the join page rather than into a preview', async () => {
    const view = renderAt(`/student/course/${OTHER}/evaluate`, 'anonymous');
    await expectLocation(view, '/join');
    expect(view.queryByText(BANNER)).toBeNull();
  });
});

describe('the menu', () => {
  const COURSE_PAGES = ['Home', 'Questions', 'Model', 'Class', 'Results', 'Settings'];
  const labels = (nav: HTMLElement) => within(nav).getAllByRole('link').map((link) => link.textContent?.trim());

  it('gives a student two pages, both in their own course', async () => {
    const view = renderAt(`/student/course/${COURSE}/compare`, 'student');
    const nav = await view.findByRole('navigation', { name: 'This course' });
    expect(labels(nav)).toEqual(['Ask and rate', 'Add a question']);
    expect(within(nav).getByRole('link', { name: 'Add a question' })).toHaveAttribute('href', `/student/course/${COURSE}/contribute`);
    expect(view.queryByRole('link', { name: 'To do' })).toBeNull();
  });

  it('gives a professor their courses, and the pages of the one that is open', async () => {
    const list = renderAt('/professor/courses', 'professor');
    expect(labels(await list.findByRole('navigation', { name: 'Main' }))).toEqual(['Your courses']);
    expect(list.queryByRole('navigation', { name: 'This course' })).toBeNull();
    cleanup();

    const course = renderAt(`/professor/course/${COURSE}/results`, 'professor');
    const nav = await course.findByRole('navigation', { name: 'This course' });
    expect(labels(nav)).toEqual(COURSE_PAGES);
    expect(within(nav).getByRole('link', { name: 'Results' })).toHaveAttribute('aria-current', 'page');
  });

  it('gives an administrator the same course pages, and three more places', async () => {
    const view = renderAt(`/professor/course/${OTHER}/results`, 'admin');
    expect(labels(await view.findByRole('navigation', { name: 'Main' }))).toEqual(['To do', 'Courses', 'People', 'Activity']);
    expect(labels(view.getByRole('navigation', { name: 'This course' }))).toEqual(COURSE_PAGES);
  });

  it('shows who is signed in with a way out, and nothing to nobody', async () => {
    const professor = renderAt('/professor/courses', 'professor');
    fireEvent.click(await professor.findByRole('button', { name: /Prof Example/ }));
    expect(professor.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    cleanup();

    const nobody = renderAt('/login', 'anonymous');
    await expectLocation(nobody, '/login');
    expect(nobody.queryByRole('navigation')).toBeNull();
  });
});

describe('the admin pages', () => {
  it('stay closed to a professor', async () => {
    for (const path of ['/admin', '/admin/people', `/admin/courses/${COURSE}`]) {
      const denied = renderAt(path, 'professor');
      await expectLocation(denied, '/forbidden');
      cleanup();
    }
  });
});

describe('instructor course isolation', () => {
  function renderAs(path: string, session: Session) {
    backendSession.current = session;
    return render(
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider initialSession={session}>
          <ComparisonRunProvider>
            <LocationProbe />
            <AppRoutes />
          </ComparisonRunProvider>
        </SessionProvider>
      </MemoryRouter>,
    );
  }

  const PROFESSOR_SECTIONS = ['', '/syllabus', '/examples', '/model', '/results', '/invite', '/ask', '/prepare'];

  it("refuses another instructor's course on every professor page, by direct URL", async () => {
    for (const section of PROFESSOR_SECTIONS) {
      const view = renderAt(`/professor/course/${OTHER}${section}`, 'professor');
      await expectLocation(view, '/forbidden');
      cleanup();
    }
  });

  it('admits an explicitly assigned co-instructor to the shared course, Ask questions included', async () => {
    const coInstructor: Session = {
      user: {
        userId: 'u-co',
        email: 'co@uw.edu',
        displayName: 'Co Instructor',
        role: 'professor',
        courseIds: [COURSE, OTHER],
      },
      participants: [],
    };
    const view = renderAs(`/professor/course/${OTHER}/ask`, coInstructor);
    await expectLocation(view, `/professor/course/${OTHER}/ask`);
    expect(await view.findByRole('heading', { level: 1, name: 'Ask anything about this course' })).toBeInTheDocument();
  });

  it('lets an administrator ask in any course, without a class code or the student page', async () => {
    const view = renderAt(`/professor/course/${OTHER}/ask`, 'admin');
    await expectLocation(view, `/professor/course/${OTHER}/ask`);
    expect(await view.findByRole('heading', { level: 1, name: 'Ask anything about this course' })).toBeInTheDocument();
    expect(view.queryByText(/You are looking at this as a student/)).toBeNull();
  });

  it("keeps an administrator's access global even with My courses only set", async () => {
    // The filter narrows the list; it never makes a course unreachable.
    window.localStorage.setItem('sml.professorCourses.mineOnly.u-admin', '1');
    const view = renderAt(`/professor/course/${OTHER}/model`, 'admin');
    await expectLocation(view, `/professor/course/${OTHER}/model`);
    window.localStorage.clear();
  });
});

describe('legacy URL redirects', () => {
  const cases: { from: string; to: string; who?: Who }[] = [
    { from: '/architecture', to: '/admin', who: 'admin' },
    { from: '/admin/system', to: '/admin', who: 'admin' },
    { from: '/admin/training', to: '/admin', who: 'admin' },
    { from: '/admin/models', to: '/admin', who: 'admin' },
    { from: '/create-course', to: '/professor/courses/new', who: 'professor' },
    { from: `/course/${COURSE}/seeds`, to: `/student/course/${COURSE}/contribute` },
    { from: `/course/${COURSE}/compare`, to: `/student/course/${COURSE}/compare` },
    { from: `/course/${COURSE}/review`, to: `/professor/course/${COURSE}/examples`, who: 'professor' },
    { from: `/course/${COURSE}/results`, to: `/professor/course/${COURSE}/results`, who: 'professor' },
    { from: `/course/${COURSE}/dataset`, to: `/professor/course/${COURSE}/examples`, who: 'admin' },
    { from: '/professor/reviews', to: '/professor/courses', who: 'professor' },
    { from: '/professor/models', to: '/professor/courses', who: 'professor' },
    { from: '/seed-builder', to: `/student/course/${COURSE}/contribute` },
    { from: '/compare', to: `/student/course/${COURSE}/compare` },
    { from: '/review', to: `/professor/course/${COURSE}/examples`, who: 'professor' },
    { from: '/dataset', to: `/professor/course/${COURSE}/examples`, who: 'admin' },
    { from: '/home', to: `/student/course/${COURSE}`, who: 'student' },
    { from: '/home', to: `/professor/course/${COURSE}`, who: 'professor' },
    { from: `/course/${COURSE}`, to: `/student/course/${COURSE}`, who: 'student' },
  ];

  for (const { from, to, who } of cases) {
    it(`redirects ${from} to ${to}${who ? ` as ${who}` : ''}`, async () => {
      const view = renderAt(from, who ?? 'student');
      await expectLocation(view, to);
    });
  }

});

describe('course id validation', () => {
  it('rejects an unsafe course id instead of rendering a course page', async () => {
    const view = renderAt('/student/course/Bad_Id/compare');
    expect(
      await view.findByText(/We couldn't find that course/i),
    ).toBeInTheDocument();
  });

  it('sends a legacy URL with an unsafe course id to the not-found page', async () => {
    const view = renderAt('/course/Bad_Id/compare');
    await expectLocation(view, '/not-found');
  });
});
