/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

const fetchSession = vi.hoisted(() => vi.fn());
vi.mock('../lib/authApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/authApi')>()),
  fetchSession,
}));

import { SessionProvider } from '../context/SessionContext';
import type { Session } from '../lib/authApi';
import { ApiError } from '../lib/httpClient';
import { LegacyCourseRedirect, LegacyFlatRedirect } from './LegacyRedirects';

const COURSE = 'css-360-winter-2026-a7rp';

function staff(role: 'professor' | 'admin'): Session {
  return {
    user: { userId: 'u1', email: 'staff@demo.test', displayName: 'Staff', role },
    participants: [],
  } as unknown as Session;
}

function Location() {
  return <p data-testid="location">{useLocation().pathname}</p>;
}

/** Opens an old link in a new tab: the session is not known yet. */
function open(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <SessionProvider>
        <Location />
        <Routes>
          <Route
            path="/course/:courseId/syllabus"
            element={<LegacyCourseRedirect student="home" professor="syllabus" admin="course" />}
          />
          <Route
            path="/syllabus"
            element={<LegacyFlatRedirect student="home" professor="syllabus" admin="course" />}
          />
          <Route path="*" element={null} />
        </Routes>
      </SessionProvider>
    </MemoryRouter>,
  );
}

afterEach(cleanup);

describe('old links opened in a new tab', () => {
  it.each([
    ['professor', `/professor/course/${COURSE}/syllabus`],
    ['admin', `/admin/courses/${COURSE}`],
  ] as const)('wait to know who is signed in before sending a %s anywhere', async (role, to) => {
    let answer: (session: Session) => void = () => undefined;
    fetchSession.mockReturnValue(new Promise<Session>((resolve) => (answer = resolve)));
    open(`/course/${COURSE}/syllabus`);

    expect(screen.getByText('Checking your session…')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(`/course/${COURSE}/syllabus`);

    answer(staff(role));
    await vi.waitFor(() => expect(screen.getByTestId('location').textContent).toBe(to));
  });

  it('do the same for the oldest links, which name no course', async () => {
    fetchSession.mockResolvedValue(staff('professor'));
    open('/syllabus');
    expect(screen.getByTestId('location')).toHaveTextContent('/syllabus');
    await vi.waitFor(() =>
      expect(screen.getByTestId('location').textContent).toMatch(/^\/professor\/course\/.+\/syllabus$/),
    );
  });

  it('stay put and offer a retry when the session cannot be checked', async () => {
    fetchSession.mockRejectedValue(new ApiError('Service unavailable', 503));
    open(`/course/${COURSE}/syllabus`);
    expect(await screen.findByRole('button', { name: /try again|retry/i })).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(`/course/${COURSE}/syllabus`);
  });
});
