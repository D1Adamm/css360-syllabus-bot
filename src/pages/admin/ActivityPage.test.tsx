/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

const { listAudit, listUsers } = vi.hoisted(() => ({ listAudit: vi.fn(), listUsers: vi.fn() }));
vi.mock('../../lib/adminPeopleApi', () => ({ listAudit, listUsers }));
vi.mock('../../hooks/useCourses', () => ({
  useCourses: () => ({ state: { status: 'ready', courses: [{ courseId: 'c1', metadata: { name: 'CSS 360' } }] } }),
}));

import { ActivityPage } from './ActivityPage';

const page = (from: number, count: number) => ({
  count,
  actions: Array.from({ length: count }, (_, index) => ({
    actionId: from - index,
    action: 'course.create',
    courseId: 'c1',
    createdAt: '2026-09-04T12:00:00Z',
    actorName: 'Admin',
  })),
});

beforeEach(() => {
  listAudit.mockReset();
  listUsers.mockReset().mockRejectedValue(new Error('no'));
});
afterEach(cleanup);

it('says what happened in words, and works without the names of the accounts', async () => {
  listAudit.mockResolvedValue(page(5, 1));
  render(<ActivityPage />);
  expect(await screen.findByText('created the course CSS 360')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Load older' })).not.toBeInTheDocument();
});

it('loads older ones under the ones that are there, and keeps those when it fails', async () => {
  listAudit.mockResolvedValueOnce(page(300, 100));
  render(<ActivityPage />);
  expect(await screen.findAllByRole('listitem')).toHaveLength(100);

  listAudit.mockRejectedValueOnce(new Error('down'));
  fireEvent.click(screen.getByRole('button', { name: 'Load older' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Older activity could not be loaded');
  expect(screen.getAllByRole('listitem')).toHaveLength(100);

  listAudit.mockResolvedValueOnce(page(200, 3));
  fireEvent.click(screen.getByRole('button', { name: 'Load older' }));
  await vi.waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(103));
  expect(listAudit).toHaveBeenLastCalledWith(100, 201);
  expect(screen.queryByRole('button', { name: 'Load older' })).not.toBeInTheDocument();

  window.scrollTo = vi.fn();
  fireEvent.click(screen.getByRole('button', { name: 'Show only the newest' }));
  expect(screen.getAllByRole('listitem')).toHaveLength(100);
  expect(screen.getByRole('button', { name: 'Load older' })).toBeInTheDocument();
});

it('offers to try again when nothing could be loaded', async () => {
  listAudit.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(page(1, 0));
  render(<ActivityPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { name: 'Nothing has happened yet' })).toBeInTheDocument();
});
