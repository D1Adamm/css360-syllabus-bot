import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { ErrorState } from '../../components/ui/ErrorState';
import { useCourses } from '../../hooks/useCourses';
import { activityByDay } from '../../lib/activity';
import { listAudit, listUsers, type AdminUser, type AuditAction } from '../../lib/adminPeopleApi';
import { formatCourseCode } from '../../lib/courseLabels';

const PAGE = 100;

/** Who changed what: invitations, accounts, courses, models, decisions and deleted ratings. */
export function ActivityPage() {
  const [actions, setActions] = useState<AuditAction[] | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { state: courses } = useCourses();

  const load = useCallback(async (before?: number) => {
    setBusy(true);
    setFailed(false);
    try {
      const { actions: next } = await listAudit(PAGE, before);
      setActions((current) => (before === undefined ? next : [...(current ?? []), ...next]));
      setMore(next.length === PAGE);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }, []);

  useEffect(() => {
    void load();
    // Only for names: without them the lines still say what happened.
    listUsers().then(({ users: all }) => setUsers(all), () => undefined);
  }, [load]);

  const days = useMemo(() => {
    const people = new Map(users.map((user) => [user.userId, user.displayName || user.email]));
    const names = new Map(
      (courses.status === 'ready' ? courses.courses : []).map(({ courseId, metadata }) => [
        courseId,
        formatCourseCode(metadata.name),
      ]),
    );
    return activityByDay(actions ?? [], {
      person: (id) => people.get(id ?? '') || 'an account',
      course: (id) => names.get(id ?? '') || id || 'a course',
    });
  }, [actions, users, courses]);

  if (!actions) {
    return failed ? (
      <ErrorState
        title="The activity could not be loaded"
        message="Nothing is lost. Try again in a moment."
        onRetry={() => void load()}
      />
    ) : (
      <p className="ui-text-muted" role="status" data-loading>
        Loading activity…
      </p>
    );
  }

  return (
    <div className="page-narrow">
      <h1 className="ui-page-header__title">{days.length > 0 ? 'Who changed what' : 'Nothing has happened yet'}</h1>
      {actions.length > PAGE && (
        <div className="long__top long__top--end" data-open="true">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setActions(actions.slice(0, PAGE));
              setMore(true);
              setFailed(false);
              window.scrollTo(0, 0);
            }}
          >
            Show only the newest
          </Button>
        </div>
      )}
      {days.map(({ day, lines }) => (
        <section key={day}>
          <h2 className="part-title">{day}</h2>
          <ul className="activity">
            {lines.map(({ id, at, who, did }) => (
              <li key={id}>
                <span>
                  <b>{who}</b> {did}
                </span>
                <time dateTime={at}>{new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</time>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {failed && (
        <p className="problem" role="alert">
          Older activity could not be loaded. Try again in a moment.
        </p>
      )}
      {more && (
        <p className="page-action">
          <Button loading={busy} loadingLabel="Loading…" onClick={() => void load(actions.at(-1)?.actionId)}>
            Load older
          </Button>
        </p>
      )}
    </div>
  );
}
