import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { FormField } from '../../components/ui/FormField';
import { FormOutcome } from '../../components/ui/FormOutcome';
import { useSession } from '../../context/SessionContext';
import { isStaff, roleForSession } from '../../context/session';
import { login } from '../../lib/authApi';
import { ApiError } from '../../lib/httpClient';
import { joinPath, roleHomePath } from '../../lib/roleRoutes';
import { waitText } from '../../lib/waitText';

/**
 * Sign-in for professors and administrators. Students have no password, and
 * the page says so before anyone types into the wrong form. A wrong password
 * and an unknown address get the same message, because the backend
 * deliberately does not tell them apart.
 */
export function LoginPage() {
  const { state, session, refresh } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const from = (location.state as { from?: string } | null)?.from;

  if (state.status === 'ready' && isStaff(session)) {
    return <Navigate to={from ?? roleHomePath(roleForSession(session))} replace />;
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!email.trim() || !password) {
      setProblem('Enter your email address and password.');
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await login(email.trim(), password);
      await refresh();
      navigate(from ?? '/', { replace: true });
    } catch (error) {
      setProblem(
        error instanceof ApiError && error.status === 429
          ? `Too many attempts. ${waitText(error.retryAfterSeconds)}`
          : error instanceof Error
            ? error.message
            : 'You could not be signed in. Try again in a moment.',
      );
    }
    setBusy(false);
  }

  return (
    <div className="door">
      <h1 className="ui-page-header__title">Sign in</h1>
      <p className="lead">For professors and administrators.</p>
      <form className="form" onSubmit={(event) => void submit(event)} noValidate>
        <FormField label="Email address">
          {({ id }) => (
            <input
              id={id}
              type="email"
              autoComplete="username"
              autoFocus
              value={email}
              disabled={busy}
              onChange={(event) => setEmail(event.target.value)}
            />
          )}
        </FormField>
        <FormField label="Password">
          {({ id }) => (
            <input
              id={id}
              type="password"
              autoComplete="current-password"
              value={password}
              disabled={busy}
              onChange={(event) => setPassword(event.target.value)}
            />
          )}
        </FormField>
        <Button type="submit" variant="primary" size="lg" loading={busy} loadingLabel="Signing in…">
          Sign in
        </Button>
        <FormOutcome busy={busy}>
          {problem && (
            <p className="problem" role="alert">
              {problem}
            </p>
          )}
        </FormOutcome>
      </form>
      <p className="door__note">Forgot your password? Ask an administrator for a new password link.</p>
      <p className="door__note">
        Students have no account. <Link to={joinPath()}>Enter a class code</Link>
      </p>
    </div>
  );
}
