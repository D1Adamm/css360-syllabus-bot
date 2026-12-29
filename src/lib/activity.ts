import type { AuditAction } from './adminPeopleApi';
import { versionNumber } from './courseTraining';

export interface Names {
  person: (userId: string | undefined) => string;
  course: (courseId: string | undefined) => string;
}

export interface ActivityLine {
  id: number;
  at: string;
  who: string;
  /** What they did, to follow the name. */
  did: string;
}

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const list = (items: string[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

function invitee(detail: Record<string, unknown>): string {
  const label = text(detail.label);
  return `${detail.kind === 'admin' ? 'an administrator' : 'a professor'}${label ? ` (${label})` : ''}`;
}

/** One thing somebody did, in words. `times` is how often in a row. */
export function describeAction(action: AuditAction, names: Names, times = 1): string {
  const detail = action.detail ?? {};
  const course = names.course(action.courseId);
  const person = names.person(action.targetId);
  const courses = Array.isArray(detail.courseIds) ? detail.courseIds.map((id) => names.course(String(id))) : [];
  const questions = times === 1 ? 'a question' : `${times} questions`;

  switch (action.action) {
    case 'bootstrap.admin_invite':
      return 'made an administrator link';
    case 'course.create':
      return `created the course ${course}`;
    case 'evaluation.delete':
      return `deleted a rating in ${course}`;
    case 'evaluations.clear': {
      const deleted = Number(detail.deleted);
      return deleted > 0 ? `deleted all ratings in ${course} (${deleted})` : `deleted all ratings in ${course}`;
    }
    case 'invitation.create':
      if (detail.kind === 'student') {
        return Number(detail.replaced) > 0
          ? `made a new class code for ${course}, and the old one stopped working`
          : `made a class code for ${course}`;
      }
      return `invited ${invitee(detail)}${courses.length > 0 ? ` for ${list(courses)}` : ''}`;
    case 'invitation.revoke':
      return detail.kind === 'student'
        ? `turned off a class code for ${course}`
        : detail.kind === 'reset'
          ? 'took back a new password link'
          : `took back an invitation for ${invitee(detail)}`;
    case 'invitation.accept':
      return `joined as ${invitee({ kind: detail.kind })}${courses.length > 0 ? ` for ${list(courses)}` : ''}`;
    case 'invitation.accept_reset':
      return 'set a new password with a link';
    case 'model.activate':
      return `gave version ${versionNumber(text(detail.version) ?? '?')} of the course model to ${course}`;
    case 'model.decline':
      return `chose not to give version ${versionNumber(text(detail.version) ?? '?')} of the course model to ${course}`;
    case 'user.disable':
      return `disabled the account of ${person}`;
    case 'user.enable':
      return `enabled the account of ${person}`;
    case 'user.role_change':
      return `made ${person} ${detail.to === 'admin' ? 'an administrator' : 'a professor'}`;
    case 'user.reset_invite':
      return `made a new password link for ${person}`;
    case 'membership.add':
      return `gave ${course} to ${person}`;
    case 'membership.remove':
      return `removed ${person} from ${course}`;
    case 'seed.review':
      switch (detail.reviewStatus) {
        case 'approved':
          return `approved ${questions} in ${course}`;
        case 'rejected':
          return `rejected ${questions} in ${course}`;
        default:
          return `changed ${questions} in ${course}`;
      }
    default:
      // Written by a newer server: say what it recorded rather than hide it.
      return `did “${action.action}”${action.courseId ? ` in ${course}` : ''}`;
  }
}

/** Reviewing is done by the dozen, so the same decision in a row is one line. */
function sameReview(a: AuditAction, b: AuditAction): boolean {
  return (
    a.action === 'seed.review' &&
    b.action === 'seed.review' &&
    a.actorUserId === b.actorUserId &&
    a.courseId === b.courseId &&
    a.detail?.reviewStatus === b.detail?.reviewStatus &&
    dayOf(a.createdAt) === dayOf(b.createdAt)
  );
}

export function dayOf(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const days = Math.round(
    (new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() -
      new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) /
      86_400_000,
  );
  if (days === 0) {
    return 'Today';
  }
  if (days === 1) {
    return 'Yesterday';
  }
  return date.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** Newest first, under the day it happened. */
export function activityByDay(actions: AuditAction[], names: Names): { day: string; lines: ActivityLine[] }[] {
  const days: { day: string; lines: ActivityLine[] }[] = [];
  for (let start = 0; start < actions.length; ) {
    const action = actions[start]!;
    let end = start + 1;
    while (end < actions.length && sameReview(action, actions[end]!)) {
      end += 1;
    }
    const day = dayOf(action.createdAt);
    if (days.at(-1)?.day !== day) {
      days.push({ day, lines: [] });
    }
    days.at(-1)!.lines.push({
      id: action.actionId,
      at: action.createdAt,
      who: action.actorName || action.actorEmail || (action.actorRole === 'operator' ? 'Someone on the server' : 'A deleted account'),
      did: describeAction(action, names, end - start),
    });
    start = end;
  }
  return days;
}
