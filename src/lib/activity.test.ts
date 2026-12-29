import { describe, expect, it } from 'vitest';
import { activityByDay, dayOf, describeAction } from './activity';
import type { AuditAction } from './adminPeopleApi';

const names = {
  person: (id: string | undefined) => ({ u1: 'Pat Example' })[id ?? ''] ?? 'an account',
  course: (id: string | undefined) => ({ c1: 'CSS 360', c2: 'CSS 350' })[id ?? ''] ?? id ?? 'a course',
};
let nextId = 100;
function action(name: string, rest: Partial<AuditAction> = {}): AuditAction {
  return { actionId: nextId--, action: name, createdAt: '2026-09-04T12:00:00', actorUserId: 'a', actorName: 'Admin', ...rest };
}

describe('describeAction', () => {
  it.each<[string, Partial<AuditAction>, string]>([
    ['bootstrap.admin_invite', {}, 'made an administrator link'],
    ['course.create', { courseId: 'c1' }, 'created the course CSS 360'],
    ['evaluation.delete', { courseId: 'c1' }, 'deleted a rating in CSS 360'],
    ['evaluations.clear', { courseId: 'c1', detail: { deleted: 12 } }, 'deleted all ratings in CSS 360 (12)'],
    ['invitation.create', { detail: { kind: 'professor', courseIds: ['c1', 'c2'], label: 'Dr. Y' } }, 'invited a professor (Dr. Y) for CSS 360 and CSS 350'],
    ['invitation.create', { detail: { kind: 'admin', courseIds: [], label: null } }, 'invited an administrator'],
    ['invitation.create', { courseId: 'c1', detail: { kind: 'student', label: 'Class', replaced: 0 } }, 'made a class code for CSS 360'],
    ['invitation.create', { courseId: 'c1', detail: { kind: 'student', replaced: 1 } }, 'made a new class code for CSS 360, and the old one stopped working'],
    ['invitation.revoke', { courseId: 'c1', detail: { kind: 'student' } }, 'turned off a class code for CSS 360'],
    ['invitation.revoke', { detail: { kind: 'admin' } }, 'took back an invitation for an administrator'],
    ['invitation.revoke', { detail: { kind: 'reset' } }, 'took back a new password link'],
    ['invitation.accept', { detail: { kind: 'professor', courseIds: ['c1'] } }, 'joined as a professor for CSS 360'],
    ['invitation.accept_reset', {}, 'set a new password with a link'],
    ['model.activate', { courseId: 'c1', detail: { version: 'v2' } }, 'gave version 2 of the course model to CSS 360'],
    ['model.decline', { courseId: 'c1', detail: { version: 'v3' } }, 'chose not to give version 3 of the course model to CSS 360'],
    ['user.disable', { targetId: 'u1' }, 'disabled the account of Pat Example'],
    ['user.enable', { targetId: 'gone' }, 'enabled the account of an account'],
    ['user.role_change', { targetId: 'u1', detail: { from: 'professor', to: 'admin' } }, 'made Pat Example an administrator'],
    ['user.reset_invite', { targetId: 'u1' }, 'made a new password link for Pat Example'],
    ['membership.add', { targetId: 'u1', courseId: 'c1' }, 'gave CSS 360 to Pat Example'],
    ['membership.remove', { targetId: 'u1', courseId: 'c1' }, 'removed Pat Example from CSS 360'],
    ['seed.review', { courseId: 'c1', detail: { reviewStatus: 'approved' } }, 'approved a question in CSS 360'],
    ['something.new', { courseId: 'c1' }, 'did “something.new” in CSS 360'],
  ])('%s', (name, rest, expected) => {
    expect(describeAction(action(name, rest), names)).toBe(expected);
  });
});

describe('activityByDay', () => {
  it('puts the same decision in a row on one line, and not across people, courses or days', () => {
    const approve = (rest: Partial<AuditAction> = {}) =>
      action('seed.review', { courseId: 'c1', detail: { reviewStatus: 'approved' }, ...rest });
    const days = activityByDay(
      [
        approve(),
        approve(),
        approve(),
        action('seed.review', { courseId: 'c1', detail: { reviewStatus: 'rejected' } }),
        approve({ actorUserId: 'b', actorName: 'Other' }),
        approve({ actorUserId: 'b', actorName: 'Other', createdAt: '2026-09-03T12:00:00' }),
      ],
      names,
    );
    expect(days.map(({ lines }) => lines.map(({ who, did }) => `${who} ${did}`))).toEqual([
      ['Admin approved 3 questions in CSS 360', 'Admin rejected a question in CSS 360', 'Other approved a question in CSS 360'],
      ['Other approved a question in CSS 360'],
    ]);
  });

  it('says who did it even when the account is gone or there never was one', () => {
    const [day] = activityByDay(
      [action('course.create', { actorName: undefined }), action('bootstrap.admin_invite', { actorName: undefined, actorRole: 'operator' })],
      names,
    );
    expect(day!.lines.map(({ who }) => who)).toEqual(['A deleted account', 'Someone on the server']);
  });

  it('names today and yesterday', () => {
    const now = new Date(2026, 8, 4, 0, 30);
    expect(dayOf(new Date(2026, 8, 4, 0, 10).toISOString(), now)).toBe('Today');
    expect(dayOf(new Date(2026, 8, 3, 23, 50).toISOString(), now)).toBe('Yesterday');
    expect(dayOf(new Date(2025, 8, 3).toISOString(), now)).toMatch(/2025/);
  });
});
