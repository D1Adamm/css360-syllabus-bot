import { useState } from 'react';
import { createInvitation, type CreatedInvitation } from '../../lib/adminPeopleApi';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { FormField } from '../ui/FormField';
import { FormOutcome } from '../ui/FormOutcome';
import { OneTimeLink } from './OneTimeLink';

/** A window to invite one person. The link takes the place of the form when it is made. */
export function InviteSomeone({
  courses,
  onCreated,
  onClose,
}: {
  courses: { courseId: string; name: string }[];
  onCreated: () => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<'professor' | 'admin'>('professor');
  const [label, setLabel] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedInvitation | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      setCreated(
        await createInvitation({
          kind,
          ...(kind === 'professor' ? { courseIds: chosen } : {}),
          ...(label.trim() ? { label: label.trim() } : {}),
        }),
      );
      onCreated();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The invitation was not made. Try again in a moment.');
    }
    setBusy(false);
  }

  if (created) {
    return (
      <Dialog title="The invitation is ready" onClose={onClose}>
        <OneTimeLink created={created} />
        <div className="ui-dialog__actions">
          <Button variant="ghost" onClick={onClose}>
            Done
          </Button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title="Invite someone" onClose={onClose}>
      <form className="form" onSubmit={(event) => void submit(event)}>
        <FormField label="They will be">
          {({ id }) => (
            <select
              id={id}
              value={kind}
              disabled={busy}
              onChange={(event) => setKind(event.target.value as 'professor' | 'admin')}
            >
              <option value="professor">A professor, for their own courses</option>
              <option value="admin">An administrator, for everything</option>
            </select>
          )}
        </FormField>
        <FormField label="Their name" optional hint="So you know later who this invitation was for.">
          {({ id, describedBy }) => (
            <input
              id={id}
              aria-describedby={describedBy}
              maxLength={120}
              value={label}
              disabled={busy}
              onChange={(event) => setLabel(event.target.value)}
            />
          )}
        </FormField>
        {kind === 'professor' && courses.length > 0 && (
          <fieldset className="plain-fieldset">
            <legend className="ui-field__label">Courses they teach</legend>
            <ul className="ticks">
              {courses.map(({ courseId, name }) => (
                <li key={courseId}>
                  <label className="tick">
                    <input
                      type="checkbox"
                      checked={chosen.includes(courseId)}
                      disabled={busy}
                      onChange={() =>
                        setChosen((all) => (all.includes(courseId) ? all.filter((id) => id !== courseId) : [...all, courseId]))
                      }
                    />
                    {name}
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        )}
        <FormOutcome busy={busy}>
          {problem && (
            <p className="problem" role="alert">
              {problem}
            </p>
          )}
        </FormOutcome>
        <div className="ui-dialog__actions">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} loadingLabel="Making the link…">
            Make a link
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
