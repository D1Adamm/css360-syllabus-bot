import { useState } from 'react';
import { Button } from '../components/ui/Button';
import { Dialog } from '../components/ui/Dialog';
import { FormField } from '../components/ui/FormField';
import { changePassword } from '../lib/authApi';

const MIN_LENGTH = 12;

type Errors = Partial<Record<'current' | 'next' | 'again' | 'form', string>>;

export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const found: Errors = {};
    if (!current) {
      found.current = 'Type your current password.';
    }
    if (next.length < MIN_LENGTH) {
      found.next = `Use at least ${MIN_LENGTH} characters.`;
    }
    if (again !== next) {
      found.again = 'This does not match the new password.';
    }
    setErrors(found);
    if (Object.keys(found).length > 0) {
      return;
    }
    setSaving(true);
    try {
      await changePassword(current, next);
      setDone(true);
    } catch (error) {
      setErrors({ form: error instanceof Error ? error.message : 'Try again in a moment.' });
    } finally {
      setSaving(false);
    }
  }

  if (done) {
    return (
      <Dialog title="Your password is changed" onClose={onClose}>
        <p className="ui-dialog__description">
          You are still signed in here. Everywhere else you were signed in, you will have to
          sign in again.
        </p>
        <div className="ui-dialog__actions">
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      </Dialog>
    );
  }

  const fields = [
    ['Current password', current, setCurrent, errors.current, 'current-password'],
    ['New password', next, setNext, errors.next, 'new-password'],
    ['New password again', again, setAgain, errors.again, 'new-password'],
  ] as const;

  return (
    <Dialog title="Change password" onClose={onClose}>
      <form className="ui-stack" onSubmit={(event) => void save(event)} noValidate>
        {fields.map(([label, value, change, error, autoComplete]) => (
          <FormField
            key={label}
            label={label}
            error={error}
            hint={label === 'New password' ? `At least ${MIN_LENGTH} characters` : undefined}
          >
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                type="password"
                value={value}
                autoComplete={autoComplete}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                disabled={saving}
                onChange={(event) => change(event.target.value)}
              />
            )}
          </FormField>
        ))}
        {errors.form && (
          <p className="ui-field__error" role="alert">
            {errors.form}
          </p>
        )}
        <div className="ui-dialog__actions">
          <Button variant="tertiary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving} loadingLabel="Saving…">
            Change password
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
