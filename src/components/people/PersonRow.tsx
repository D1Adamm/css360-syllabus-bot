import { useState } from 'react';
import { Link } from 'react-router-dom';
import { createResetInvite, updateUser, type AdminUser, type CreatedInvitation } from '../../lib/adminPeopleApi';
import { professorCourseHomePath } from '../../lib/roleRoutes';
import { Button } from '../ui/Button';
import { ConfirmDialog, type ConfirmDialogProps } from '../ui/ConfirmDialog';
import { Icon } from '../ui/Icon';
import { usePopup } from '../ui/usePopup';
import { OneTimeLink, whenText } from './OneTimeLink';

type Ask = 'role' | 'disable';

/** One account: who it is, the courses, and a menu with what can be done about it. */
export function PersonRow({
  user,
  me,
  courseName,
  onChanged,
}: {
  user: AdminUser;
  /** Your own account: nobody can lock themselves out. */
  me: boolean;
  courseName: (courseId: string) => string;
  onChanged: () => Promise<void>;
}) {
  const { open, setOpen, rootRef, buttonRef } = usePopup();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [link, setLink] = useState<CreatedInvitation | null>(null);
  const name = user.displayName || user.email;
  const admin = user.role === 'admin';

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      await onChanged();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'That did not work. Try again in a moment.');
    }
    setBusy(false);
    setAsk(null);
  }

  function choose(action: () => void) {
    // The window that opens gives focus back to this button.
    buttonRef.current?.focus();
    setOpen(false);
    action();
  }

  const questions: Record<Ask, Pick<ConfirmDialogProps, 'title' | 'description' | 'confirmLabel' | 'tone' | 'onConfirm'>> = {
    role: {
      title: admin ? `Make ${name} a professor?` : `Make ${name} an administrator?`,
      description: admin
        ? 'They will only see the courses they teach.'
        : 'They will see every course, and can change accounts, models and ratings.',
      confirmLabel: admin ? 'Make professor' : 'Make administrator',
      onConfirm: () => void run(() => updateUser(user.userId, { role: admin ? 'professor' : 'admin' })),
    },
    disable: {
      title: `Disable the account of ${name}?`,
      description: 'They are signed out everywhere and cannot sign in until you enable it again. Nothing they made is deleted.',
      confirmLabel: 'Disable account',
      tone: 'danger',
      onConfirm: () => void run(() => updateUser(user.userId, { disabled: true })),
    },
  };

  return (
    <li className="person" data-disabled={user.disabled}>
      <span className="person__initial" aria-hidden="true">
        {name.trim().charAt(0).toUpperCase()}
      </span>
      <div className="person__text">
        <p className="person__name">
          <b>{name}</b>
          {me && <span>(you)</span>}
          <span className="person__role">{user.disabled ? 'Disabled' : admin ? 'Administrator' : 'Professor'}</span>
        </p>
        <p>
          {user.email}
          {user.lastLoginAt ? `, last signed in ${whenText(user.lastLoginAt)}` : ', has not signed in yet'}
        </p>
        {user.courseIds.length > 0 && (
          <ul className="person__courses" aria-label={`Courses of ${name}`}>
            {user.courseIds.map((courseId) => (
              <li key={courseId}>
                <Link to={professorCourseHomePath(courseId)}>{courseName(courseId)}</Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      {!(me && user.disabled) && (
        <div ref={rootRef} className="popup-root">
          <button
            ref={buttonRef}
            type="button"
            className="icon-button"
            aria-label={`Change ${name}`}
            aria-expanded={open}
            disabled={busy}
            onClick={() => setOpen(!open)}
          >
            <Icon name="more" size={20} />
          </button>
          <div className="popup popup--right" data-open={open} inert={!open}>
            {!user.disabled && (
              <button
                type="button"
                onClick={() => choose(() => void run(async () => setLink(await createResetInvite(user.userId))))}
              >
                New password link
              </button>
            )}
            {!me && !user.disabled && (
              <button type="button" onClick={() => choose(() => setAsk('role'))}>
                {admin ? 'Make professor' : 'Make administrator'}
              </button>
            )}
            {!me && (
              <button
                type="button"
                onClick={() =>
                  choose(() =>
                    user.disabled ? void run(() => updateUser(user.userId, { disabled: false })) : setAsk('disable'),
                  )
                }
              >
                {user.disabled ? 'Enable account' : 'Disable account'}
              </button>
            )}
          </div>
        </div>
      )}
      {(link || problem) && (
        <div className="person__below">
          {link && (
            <>
              <OneTimeLink created={link} />
              <Button variant="ghost" onClick={() => setLink(null)}>
                Done
              </Button>
            </>
          )}
          {problem && (
            <p className="problem" role="alert">
              {problem}
            </p>
          )}
        </div>
      )}
      <ConfirmDialog open={ask !== null} busy={busy} onCancel={() => setAsk(null)} {...questions[ask ?? 'role']} />
    </li>
  );
}
