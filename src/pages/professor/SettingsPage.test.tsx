/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

const session = vi.hoisted(() => ({ role: 'professor' }));
const course = vi.hoisted(() => ({ metadata: null as object | null, retry: vi.fn() }));
const api = vi.hoisted(() => ({
  hasCourseSyllabusFile: vi.fn(),
  uploadCourseSyllabus: vi.fn(),
  fetchCourseSyllabusText: vi.fn(),
  courseSyllabusFileUrl: () => '/api/courses/demo/syllabus/file',
}));
const people = vi.hoisted(() => ({ listUsers: vi.fn(), addMembership: vi.fn(), removeMembership: vi.fn() }));
vi.mock('../../context/CourseContext', () => ({ useCourseId: () => 'demo' }));
vi.mock('../../context/SessionContext', () => ({ useSession: () => ({ session: { user: { role: session.role }, participants: [] } }) }));
vi.mock('../../hooks/useCourseMetadata', () => ({
  useCourseMetadata: () => ({ state: { status: course.metadata ? 'ready' : 'loading' }, ...course }),
}));
vi.mock('../../lib/api', async () => ({ ApiError: (await import('../../lib/httpClient')).ApiError, ...api }));
vi.mock('../../lib/adminPeopleApi', () => people);

import { ApiError } from '../../lib/httpClient';
import { SettingsPage } from './SettingsPage';

const syllabus = (name = 'new.pdf') => new File(['x'], name, { type: 'application/pdf' });
const choose = (file: File) => fireEvent.change(screen.getByLabelText(/syllabus file/i, { selector: 'input' }), { target: { files: [file] } });
const user = (userId: string, courseIds: string[], over = {}) => ({ userId, email: `${userId}@demo.test`, displayName: userId.toUpperCase(), role: 'professor', disabled: false, courseIds, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  session.role = 'professor';
  course.metadata = { name: 'DEMO 1', syllabusStatus: 'indexed', syllabusFileName: 'old.pdf' };
  api.hasCourseSyllabusFile.mockResolvedValue(true);
  api.uploadCourseSyllabus.mockResolvedValue({ replaced: true });
  people.listUsers.mockResolvedValue({ users: [user('ann', ['demo']), user('bob', []), user('gone', [], { disabled: true })] });
});
afterEach(cleanup);

describe('SettingsPage: the syllabus', () => {
  it('opens the file in one place and replaces it only after a yes', async () => {
    render(<SettingsPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'The answers come from old.pdf' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Open syllabus file' })).toHaveAttribute('href', '/api/courses/demo/syllabus/file');
    const file = syllabus();
    choose(file);
    expect(api.uploadCourseSyllabus).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Replace syllabus' }));
    expect(await screen.findByText('The new syllabus is in use.')).toBeInTheDocument();
    expect(api.uploadCourseSyllabus).toHaveBeenCalledWith('demo', file);
    expect(course.retry).toHaveBeenCalled();
  });

  it('a failed replacement says the old one is still used, and tries the same file again', async () => {
    api.uploadCourseSyllabus.mockRejectedValueOnce(new ApiError('boom', 503));
    render(<SettingsPage />);
    choose(syllabus());
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Replace syllabus' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The current syllabus is still in use.');
    fireEvent.click(screen.getByRole('button', { name: 'Try new.pdf again' }));
    expect(await screen.findByText('The new syllabus is in use.')).toBeInTheDocument();
  });

  it('refuses a wrong file before sending or asking anything', () => {
    render(<SettingsPage />);
    choose(syllabus('notes.docx'));
    expect(screen.getByRole('alert')).toHaveTextContent('Only .pdf and .txt');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a course without a syllabus starts with the upload', async () => {
    course.metadata = { name: 'DEMO 1', syllabusStatus: 'not_uploaded', syllabusFileName: null };
    api.uploadCourseSyllabus.mockResolvedValue({ replaced: false });
    render(<SettingsPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'There is no syllabus yet' })).toBeInTheDocument();
    choose(syllabus());
    fireEvent.click(screen.getByRole('button', { name: 'Upload syllabus' }));
    await waitFor(() => expect(api.uploadCourseSyllabus).toHaveBeenCalled());
  });

  it('reads the text only when it is opened', async () => {
    api.fetchCourseSyllabusText.mockResolvedValue({ text: 'Week 1: robots' });
    render(<SettingsPage />);
    expect(api.fetchCourseSyllabusText).not.toHaveBeenCalled();
    const details = screen.getByText('Text the assistant reads').closest('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(await screen.findByText('Week 1: robots')).toBeInTheDocument();
  });
});

describe('SettingsPage: who teaches the course', () => {
  it('is for administrators', async () => {
    render(<SettingsPage />);
    expect(screen.queryByText('Who teaches this course')).toBeNull();
    expect(screen.queryByText(/Course id/)).toBeNull();
    expect(people.listUsers).not.toHaveBeenCalled();
  });

  it('adds somebody at once, and asks before removing', async () => {
    session.role = 'admin';
    render(<SettingsPage />);
    const pick = await screen.findByRole('combobox', { name: 'Person to add' });
    expect(within(pick).queryByText(/GONE/)).toBeNull();
    fireEvent.change(pick, { target: { value: 'bob' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(people.addMembership).toHaveBeenCalledWith('bob', 'demo'));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove ANN' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Remove ANN' }));
    expect(people.removeMembership).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(people.removeMembership).toHaveBeenCalledWith('ann', 'demo'));
  });
});
