/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

const api = vi.hoisted(() => ({
  listUsers: vi.fn(),
  updateUser: vi.fn(),
  createInvitation: vi.fn(),
  listInvitations: vi.fn(),
  revokeInvitation: vi.fn(),
  createResetInvite: vi.fn(),
}));
vi.mock('../../lib/adminPeopleApi', async () => ({
  ...(await vi.importActual<typeof import('../../lib/adminPeopleApi')>('../../lib/adminPeopleApi')),
  ...api,
}));
vi.mock('../../hooks/useCourses', () => ({
  useCourses: () => ({
    state: {
      status: 'ready',
      courses: [
        { courseId: 'css-360', metadata: { name: 'CSS 360' } },
        { courseId: 'css-350', metadata: { name: 'CSS 350' } },
      ],
    },
  }),
}));

import { professorCourseHomePath } from '../../lib/roleRoutes';
import { SessionProvider } from '../../context/SessionContext';
import { PeoplePage } from './PeoplePage';

const ADMIN = { userId: 'u-admin', email: 'admin@uw.edu', displayName: 'Admin', role: 'admin' as const, courseIds: [] };
const PROF = {
  userId: 'u-prof',
  email: 'prof@uw.edu',
  displayName: 'Prof Example',
  role: 'professor' as const,
  disabled: false,
  courseIds: ['css-360'],
};
const LINK = { invitationId: 'i1', kind: 'professor', status: 'active', createdAt: '2026-09-04T12:00:00Z', courseIds: [], token: 'tok', path: '/invite/tok' };

async function renderPage() {
  render(
    <MemoryRouter>
      <SessionProvider initialSession={{ user: ADMIN, participants: [] }}>
        <PeoplePage />
      </SessionProvider>
    </MemoryRouter>,
  );
  return screen.findByRole('list', { name: 'People' });
}
function choose(person: string, action: string) {
  const button = screen.getByRole('button', { name: `Change ${person}` });
  fireEvent.click(button);
  fireEvent.click(within(button.closest('li')!).getByRole('button', { name: action }));
}
const answer = (name: string) => fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name }));

beforeEach(() => {
  Object.values(api).forEach((mock) => mock.mockReset());
  api.listUsers.mockResolvedValue({ count: 2, users: [{ ...ADMIN, disabled: false }, PROF] });
  api.listInvitations.mockResolvedValue({ count: 0, invitations: [] });
});
afterEach(cleanup);

describe('the people', () => {
  it('shows who can sign in, what they are, and links to their courses', async () => {
    const list = await renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('2 people can sign in');
    expect(within(list).getByText('Administrator')).toBeInTheDocument();
    expect(within(list).getByText('Professor')).toBeInTheDocument();
    expect(within(list).getByRole('link', { name: 'CSS 360' })).toHaveAttribute('href', professorCourseHomePath('css-360'));
  });

  it('never offers to change your own role or lock yourself out', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Change Admin' }));
    const own = screen.getByRole('button', { name: 'Change Admin' }).closest('li')!;
    expect(within(own).getByRole('button', { name: 'New password link' })).toBeInTheDocument();
    expect(within(own).queryByText('Disable account')).not.toBeInTheDocument();
    expect(within(own).queryByText('Make professor')).not.toBeInTheDocument();
  });

  it.each([
    ['Make administrator', 'Make administrator', { role: 'admin' }],
    ['Disable account', 'Disable account', { disabled: true }],
  ])('%s asks first', async (item, confirm, patch) => {
    api.updateUser.mockResolvedValue(PROF);
    await renderPage();
    choose('Prof Example', item);
    expect(api.updateUser).not.toHaveBeenCalled();
    answer('Cancel');
    expect(api.updateUser).not.toHaveBeenCalled();
    choose('Prof Example', item);
    answer(confirm);
    await waitFor(() => expect(api.updateUser).toHaveBeenCalledWith('u-prof', patch));
    await waitFor(() => expect(api.listUsers).toHaveBeenCalledTimes(2));
  });

  it('enables an account at once, and offers a disabled one nothing else', async () => {
    api.listUsers.mockResolvedValue({ count: 2, users: [{ ...ADMIN, disabled: false }, { ...PROF, disabled: true }] });
    api.updateUser.mockResolvedValue(PROF);
    const list = await renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Only you can sign in');
    expect(within(list).getByText('Disabled')).toBeInTheDocument();
    expect(within(list).getAllByText('New password link')).toHaveLength(1); // the admin's own
    choose('Prof Example', 'Enable account');
    await waitFor(() => expect(api.updateUser).toHaveBeenCalledWith('u-prof', { disabled: false }));
  });

  it('puts a new password link under the person it is for', async () => {
    api.createResetInvite.mockResolvedValue({ ...LINK, kind: 'reset' });
    await renderPage();
    choose('Prof Example', 'New password link');
    const link = await screen.findByText(`${window.location.origin}/invite/tok`);
    expect(link.closest('li')).toHaveTextContent('Prof Example');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText(/\/invite\/tok/)).not.toBeInTheDocument();
  });

  it('says on the row what went wrong', async () => {
    api.updateUser.mockRejectedValue(new Error('This is the last administrator.'));
    await renderPage();
    choose('Prof Example', 'Disable account');
    answer('Disable account');
    expect((await screen.findByRole('alert')).closest('li')).toHaveTextContent('Prof Example');
    expect(screen.getByRole('alert')).toHaveTextContent('This is the last administrator.');
  });
});

describe('inviting', () => {
  it('makes a link for a professor and their courses, and shows it once', async () => {
    api.createInvitation.mockResolvedValue(LINK);
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Invite someone' }));
    fireEvent.change(screen.getByLabelText(/Their name/), { target: { value: ' Dr. Y ' } });
    fireEvent.click(screen.getByLabelText('CSS 350'));
    fireEvent.click(screen.getByRole('button', { name: 'Make a link' }));
    expect(await screen.findByText(`${window.location.origin}/invite/tok`)).toBeInTheDocument();
    expect(api.createInvitation).toHaveBeenCalledWith({ kind: 'professor', courseIds: ['css-350'], label: 'Dr. Y' });
    expect(api.listInvitations).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText(/\/invite\/tok/)).not.toBeInTheDocument();
  });

  it('asks no courses for an administrator, and keeps what was typed when it fails', async () => {
    api.createInvitation.mockRejectedValue(new Error('Too many invitations.'));
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Invite someone' }));
    fireEvent.click(screen.getByLabelText('CSS 350'));
    fireEvent.change(screen.getByLabelText(/They will be/), { target: { value: 'admin' } });
    fireEvent.change(screen.getByLabelText(/Their name/), { target: { value: 'Dr. Y' } });
    expect(screen.queryByLabelText('CSS 350')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Make a link' }));
    expect(await screen.findByText('Too many invitations.')).toBeInTheDocument();
    expect(api.createInvitation).toHaveBeenCalledWith({ kind: 'admin', label: 'Dr. Y' });
    expect(screen.getByLabelText(/Their name/)).toHaveValue('Dr. Y');
  });
});

describe('links', () => {
  const links = [
    { ...LINK, label: 'Dr. Z', courseIds: ['css-360'], expiresAt: '2026-09-11T12:00:00Z' },
    { ...LINK, invitationId: 'i2', kind: 'reset', status: 'used', label: 'reset for prof@uw.edu', createdByName: 'Admin' },
  ];

  it('separates the open ones from the earlier ones, and never shows a link again', async () => {
    api.listInvitations.mockResolvedValue({ count: 2, invitations: links });
    await renderPage();
    const open = screen.getByRole('list', { name: 'Links nobody has used yet' });
    expect(open).toHaveTextContent('New professor: Dr. Z');
    expect(open).toHaveTextContent('CSS 360, works until');
    expect(screen.getByText('Earlier links (1)')).toBeInTheDocument();
    expect(screen.getByText(/New password: prof@uw.edu/)).toBeInTheDocument();
    expect(screen.queryByText(/\/invite\//)).not.toBeInTheDocument();
  });

  it('asks before taking one back', async () => {
    api.listInvitations.mockResolvedValue({ count: 2, invitations: links });
    api.revokeInvitation.mockResolvedValue({});
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Take back New professor: Dr. Z' }));
    expect(api.revokeInvitation).not.toHaveBeenCalled();
    answer('Take back');
    await waitFor(() => expect(api.revokeInvitation).toHaveBeenCalledWith('i1'));
  });
});

it('offers to try again when the people could not be loaded', async () => {
  api.listUsers.mockRejectedValueOnce(new Error('down'));
  render(
    <MemoryRouter>
      <SessionProvider initialSession={{ user: ADMIN, participants: [] }}>
        <PeoplePage />
      </SessionProvider>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('list', { name: 'People' })).toBeInTheDocument();
});
