import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ProblemPage } from '../../components/ProblemPage';
import { Button } from '../../components/ui/Button';
import { FormField } from '../../components/ui/FormField';
import { FormOutcome } from '../../components/ui/FormOutcome';
import { useSession } from '../../context/SessionContext';
import { roleForSession } from '../../context/session';
import { acceptInvitation, previewInvitation, type InvitationPreview } from '../../lib/authApi';
import { formatCourseCode } from '../../lib/courseLabels';
import { ApiError } from '../../lib/httpClient';
import { loginPath, roleHomePath } from '../../lib/roleRoutes';

const MIN_PASSWORD_LENGTH = 12;

type Preview = { status: 'loading' } | { status: 'invalid' } | { status: 'failed' } | { status: 'ready'; invitation: InvitationPreview };
type Field = 'email' | 'name' | 'password' | 'again';
const EMPTY: Record<Field, string> = { email: '', name: '', password: '', again: '' };

/** What saying yes does, before anything is asked. */
function promise({ kind, courses, targetEmail }: InvitationPreview): { title: string; text: string } {
  if (kind === 'reset') {
    return {
      title: 'Choose a new password',
      text: `For the account ${targetEmail ?? ''}. Everywhere else it is signed in, it will be signed out.`,
    };
  }
  if (kind === 'admin') {
    return {
      title: 'Create your administrator account',
      text: 'You will see every course, and can change accounts, models and ratings.',
    };
  }
  const names = courses.map((course) => formatCourseCode(course.name) || course.courseId);
  return {
    title: 'Create your professor account',
    text: names.length > 0 ? `You will teach ${names.join(', ')}.` : 'You can create your courses after this.',
  };
}

function check(values: Record<Field, string>, reset: boolean): Partial<Record<Field, string>> {
  const found: Partial<Record<Field, string>> = {};
  if (!reset && !values.email.includes('@')) {
    found.email = 'Enter the email address you will sign in with.';
  }
  if (!reset && !values.name.trim()) {
    found.name = 'Enter your name.';
  }
  if (values.password.length < MIN_PASSWORD_LENGTH) {
    found.password = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  } else if (values.password !== values.again) {
    found.again = 'This does not match the password above.';
  }
  return found;
}

/**
 * Accepting an invitation, or setting a new password with a link.
 *
 * The link is the credential, so the page says what it does before it asks for
 * anything. The backend uses it up in the same step that makes the account.
 */
export function AcceptInvitePage() {
  const { token = '' } = useParams<{ token: string }>();
  const { setSession } = useSession();
  const navigate = useNavigate();
  const [preview, setPreview] = useState<Preview>({ status: 'loading' });
  const [values, setValues] = useState(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [problem, setProblem] = useState<{ text: string; taken: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    let current = true;
    setPreview({ status: 'loading' });
    previewInvitation(token).then(
      (invitation) => current && setPreview({ status: 'ready', invitation }),
      // Only the server saying so makes a link bad. No answer is not an answer.
      (error: unknown) =>
        current && setPreview(error instanceof ApiError && error.status === 404 ? { status: 'invalid' } : { status: 'failed' }),
    );
    return () => {
      current = false;
    };
  }, [token]);
  useEffect(() => load(), [load]);

  if (preview.status === 'loading') {
    return (
      <p className="ui-text-muted" role="status">
        Checking your link…
      </p>
    );
  }
  if (preview.status === 'invalid') {
    return (
      <ProblemPage
        title="This link no longer works"
        message="A link works once and for a limited time. Ask the administrator who sent it for a new one."
      />
    );
  }
  if (preview.status === 'failed') {
    return (
      <ProblemPage title="Your link could not be checked" message="The server did not answer. Try again in a moment.">
        <Button variant="primary" onClick={load}>
          Try again
        </Button>
      </ProblemPage>
    );
  }

  const reset = preview.invitation.kind === 'reset';
  const { title, text } = promise(preview.invitation);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const found = check(values, reset);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const session = await acceptInvitation(token, {
        password: values.password,
        ...(reset ? {} : { email: values.email.trim(), displayName: values.name.trim() }),
      });
      setSession(session);
      navigate(roleHomePath(roleForSession(session)), { replace: true });
    } catch (error) {
      const taken = error instanceof ApiError && error.status === 409;
      setProblem({
        taken,
        text: taken
          ? 'There is already an account with this email address.'
          : error instanceof Error
            ? error.message
            : 'It was not saved. Try again in a moment.',
      });
    }
    setBusy(false);
  }

  const fields: { name: Field; label: string; type: string; autoComplete: string; hint?: string }[] = [
    ...(reset
      ? []
      : [
          { name: 'email' as const, label: 'Email address', type: 'email', autoComplete: 'username' },
          { name: 'name' as const, label: 'Your name', type: 'text', autoComplete: 'name' },
        ]),
    {
      name: 'password',
      label: 'Password',
      type: 'password',
      autoComplete: 'new-password',
      hint: `At least ${MIN_PASSWORD_LENGTH} characters. A few words are easier to remember than a code.`,
    },
    { name: 'again', label: 'Password again', type: 'password', autoComplete: 'new-password' },
  ];

  return (
    <div className="door">
      <h1 className="ui-page-header__title">{title}</h1>
      <p className="lead">{text}</p>
      <form className="form" onSubmit={(event) => void submit(event)} noValidate>
        {fields.map(({ name, label, hint, ...input }) => (
          <FormField key={name} label={label} hint={hint} error={errors[name]}>
            {({ id, describedBy, invalid }) => (
              <input
                {...input}
                id={id}
                value={values[name]}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                disabled={busy}
                onChange={(event) => setValues((all) => ({ ...all, [name]: event.target.value }))}
              />
            )}
          </FormField>
        ))}
        <Button type="submit" variant="primary" size="lg" loading={busy} loadingLabel="Saving…">
          {reset ? 'Save and sign in' : 'Create account'}
        </Button>
        <FormOutcome busy={busy}>
          {problem && (
            <p className="problem" role="alert">
              {problem.text} {problem.taken && <Link to={loginPath()}>Sign in instead</Link>}
            </p>
          )}
        </FormOutcome>
      </form>
    </div>
  );
}
