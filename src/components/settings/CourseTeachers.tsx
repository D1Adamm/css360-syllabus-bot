import { useCallback, useEffect, useState } from 'react';
import { addMembership, listUsers, removeMembership, type AdminUser } from '../../lib/adminPeopleApi';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ErrorState } from '../ui/ErrorState';

/**
 * Who teaches this course. Shown to admins only.
 *
 * An admin can open every course without being on this list. Somebody added
 * here gets the course in their own list, and a professor can open it only
 * because of it.
 */
export function CourseTeachers({ courseId }: { courseId: string }) {
  const [users, setUsers] = useState<AdminUser[] | 'loading' | 'error'>('loading');
  const [choice, setChoice] = useState('');
  const [removing, setRemoving] = useState<AdminUser | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setUsers((await listUsers()).users);
    } catch {
      setUsers('error');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      setChoice('');
      await load();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'That did not work. Try again in a moment.');
    }
    setBusy(false);
    setRemoving(null);
  }

  const all = Array.isArray(users) ? users : [];
  const teachers = all.filter((user) => user.courseIds.includes(courseId));
  const others = all.filter((user) => !user.disabled && !user.courseIds.includes(courseId));
  const nameOf = (user: AdminUser) => user.displayName || user.email;

  return (
    <section className="card" aria-labelledby="teachers-title">
      <h2 id="teachers-title">Who teaches this course</h2>
      {users === 'loading' && (
        <p className="card__lead" role="status" data-loading>
          Loading…
        </p>
      )}
      {users === 'error' && (
        <ErrorState title="The list could not be loaded" message="Nothing has changed." onRetry={() => void load()} />
      )}
      {Array.isArray(users) && (
        <>
          {teachers.length === 0 && <p className="card__lead">Nobody yet. Only admins can open it.</p>}
          <ul className="people">
            {teachers.map((user) => (
              <li key={user.userId}>
                <span>
                  <b>{nameOf(user)}</b>
                  {user.displayName && <small>{user.email}</small>}
                </span>
                <Button variant="ghost" aria-label={`Remove ${nameOf(user)}`} disabled={busy} onClick={() => setRemoving(user)}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
          {others.length > 0 && (
            <form
              className="inline-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (choice) {
                  void run(() => addMembership(choice, courseId));
                }
              }}
            >
              <label className="ui-visually-hidden" htmlFor="add-teacher">
                Person to add
              </label>
              <select id="add-teacher" className="ui-input" value={choice} disabled={busy} onChange={(event) => setChoice(event.target.value)}>
                <option value="">Choose a person</option>
                {others.map((user) => (
                  <option key={user.userId} value={user.userId}>
                    {user.displayName ? `${user.displayName}, ${user.email}` : user.email}
                  </option>
                ))}
              </select>
              <Button type="submit" disabled={busy || !choice}>
                Add
              </Button>
            </form>
          )}
        </>
      )}
      <p className="problem" role="alert">
        {problem}
      </p>
      <ConfirmDialog
        open={removing !== null}
        tone="danger"
        title={`Remove ${removing ? nameOf(removing) : ''} from this course?`}
        description={
          removing?.role === 'admin'
            ? 'It leaves their list of courses. As an admin they can still open it.'
            : 'They can no longer open it. Their account and other courses stay.'
        }
        confirmLabel="Remove"
        busy={busy}
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing && void run(() => removeMembership(removing.userId, courseId))}
      />
    </section>
  );
}
