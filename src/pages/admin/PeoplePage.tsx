import { useCallback, useEffect, useMemo, useState } from 'react';
import { InviteSomeone } from '../../components/people/InviteSomeone';
import { whenText } from '../../components/people/OneTimeLink';
import { PersonRow } from '../../components/people/PersonRow';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { ErrorState } from '../../components/ui/ErrorState';
import { Icon } from '../../components/ui/Icon';
import { useSession } from '../../context/SessionContext';
import { useCourses } from '../../hooks/useCourses';
import {
  listInvitations,
  listUsers,
  revokeInvitation,
  type AdminInvitation,
  type AdminUser,
} from '../../lib/adminPeopleApi';
import { formatCourseCode } from '../../lib/courseLabels';

const ENDED: Record<string, string> = { used: 'Used', revoked: 'Taken back', expired: 'Ran out' };

function invitationName({ kind, label }: AdminInvitation): string {
  const what =
    kind === 'admin' ? 'New administrator' : kind === 'reset' ? 'New password' : 'New professor';
  // The server names a password link "reset for <address>".
  const who = kind === 'reset' ? label?.replace(/^reset for /, '') : label;
  return who ? `${what}: ${who}` : what;
}

/** Who can sign in, what they can do, and the links that let somebody new in. */
export function PeoplePage() {
  const { session } = useSession();
  const { state: coursesState } = useCourses();
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [invitations, setInvitations] = useState<AdminInvitation[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [revoking, setRevoking] = useState<AdminInvitation | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);

  const courses = useMemo(
    () =>
      (coursesState.status === 'ready' ? coursesState.courses : []).map(({ courseId, metadata }) => ({
        courseId,
        name: formatCourseCode(metadata.name) || courseId,
      })),
    [coursesState],
  );
  const courseName = useCallback(
    (courseId: string) => courses.find((course) => course.courseId === courseId)?.name ?? courseId,
    [courses],
  );

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const [accounts, links] = await Promise.all([listUsers(), listInvitations()]);
      setUsers(accounts.users);
      setInvitations(links.invitations);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function revoke() {
    if (!revoking) {
      return;
    }
    const { invitationId } = revoking;
    setBusy(true);
    setProblem(null);
    try {
      await revokeInvitation(invitationId);
      await load();
    } catch (error) {
      setProblem({
        id: invitationId,
        text: error instanceof Error ? error.message : 'It was not taken back. Try again in a moment.',
      });
    }
    setBusy(false);
    setRevoking(null);
  }

  if (!users || !invitations) {
    return failed ? (
      <ErrorState
        title="The people could not be loaded"
        message="No account has changed. Try again in a moment."
        onRetry={() => void load()}
      />
    ) : (
      <p className="ui-text-muted" role="status" data-loading>
        Loading people…
      </p>
    );
  }

  const enabled = users.filter((user) => !user.disabled).length;
  const open = invitations.filter(({ status }) => status === 'active');
  const ended = invitations.filter(({ status }) => status !== 'active');

  return (
    // The names of the courses come on their own, and make their links wider.
    <div className="page-narrow" data-loading={coursesState.status === 'loading' ? true : undefined}>
      <div className="page-top">
        <h1 className="ui-page-header__title">
          {enabled === 1 ? 'Only you can sign in' : `${enabled} people can sign in`}
        </h1>
        <Button variant="primary" iconLeft="add" onClick={() => setInviting(true)}>
          Invite someone
        </Button>
      </div>
      <p className="lead">Students are not here. They join with a class code and have no account.</p>

      <ul className="persons" aria-label="People">
        {users.map((user) => (
          <PersonRow
            key={user.userId}
            user={user}
            me={user.userId === session.user?.userId}
            courseName={courseName}
            onChanged={load}
          />
        ))}
      </ul>

      {open.length > 0 && (
        <>
          <h2 className="part-title">Links nobody has used yet</h2>
          <ul className="people" aria-label="Links nobody has used yet">
            {open.map((invitation) => (
              <li key={invitation.invitationId}>
                <span>
                  {invitationName(invitation)}
                  <small>
                    {[
                      invitation.courseIds.map(courseName).join(', '),
                      invitation.expiresAt && `works until ${whenText(invitation.expiresAt)}`,
                    ]
                      .filter(Boolean)
                      .join(', ')}
                  </small>
                  {problem?.id === invitation.invitationId && (
                    <span className="problem" role="alert">
                      {problem.text}
                    </span>
                  )}
                </span>
                <Button
                  size="sm"
                  aria-label={`Take back ${invitationName(invitation)}`}
                  disabled={busy}
                  onClick={() => setRevoking(invitation)}
                >
                  Take back
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      {ended.length > 0 && (
        <details className="more page-action">
          <summary>
            <Icon name="next" size={16} />
            Earlier links ({ended.length})
          </summary>
          <ul className="people">
            {ended.map((invitation) => (
              <li key={invitation.invitationId}>
                <span>
                  {invitationName(invitation)}
                  <small>
                    {ENDED[invitation.status]}, made {whenText(invitation.createdAt)}
                    {invitation.createdByName && ` by ${invitation.createdByName}`}
                  </small>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {inviting && (
        <InviteSomeone courses={courses} onCreated={() => void load()} onClose={() => setInviting(false)} />
      )}
      <ConfirmDialog
        open={revoking !== null}
        title="Take this link back?"
        description="It stops working. You can make another one."
        confirmLabel="Take back"
        busy={busy}
        onConfirm={() => void revoke()}
        onCancel={() => setRevoking(null)}
      />
    </div>
  );
}
