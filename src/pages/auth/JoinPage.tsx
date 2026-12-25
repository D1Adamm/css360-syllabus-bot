import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { Callout } from '../../components/ui/Callout';
import { FormField } from '../../components/ui/FormField';
import { PageHeader } from '../../components/ui/PageHeader';
import { useSession } from '../../context/SessionContext';
import { ApiError } from '../../lib/httpClient';
import { joinCourse } from '../../lib/authApi';
import { loginPath, roleHomePath, studentCourseHomePath } from '../../lib/roleRoutes';

/**
 * The refusal for too many wrong codes, with the real wait.
 *
 * The limit is shared by everyone on the same network, so the person reading
 * this may not have mistyped anything.
 */
function tooManyCodesMessage(retryAfterSeconds: number | undefined): string {
  if (retryAfterSeconds === undefined) {
    return 'Too many wrong codes were entered from your network. Try again in a few minutes.';
  }
  const minutes = Math.ceil(retryAfterSeconds / 60);
  return (
    'Too many wrong codes were entered from your network. ' +
    `Try again in ${minutes === 1 ? 'about a minute' : `about ${minutes} minutes`}.`
  );
}

/**
 * The student way in.
 *
 * Type the six-character code from the board, press Join, and land in the
 * course. A link that already carries the code (`/join/7K4P9X`, for Canvas)
 * submits itself. No name, no email, no account: the browser remembers every
 * course it joins, so a returning student is taken straight back in and a
 * second course is simply another code.
 *
 * The code is shown upper-case as it is typed, because that is how it is
 * written on the board and how the backend normalises it anyway.
 */
export function JoinPage() {
  const { code: codeFromLink } = useParams<{ code?: string }>();
  const { session, refresh } = useSession();
  const remembered = session.participants.length;
  const navigate = useNavigate();
  const [code, setCode] = useState(codeFromLink ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const autoSubmitted = useRef(false);

  async function submit(candidate: string) {
    const trimmed = candidate.trim();
    if (!trimmed) {
      setError('Enter the class code your instructor shared.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await joinCourse(trimmed);
      await refresh();
      navigate(studentCourseHomePath(result.courseId), { replace: true });
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.status === 429
          ? tooManyCodesMessage(caught.retryAfterSeconds)
          : caught instanceof Error
            ? caught.message
            : "That code isn't valid right now.",
      );
    } finally {
      setBusy(false);
    }
  }

  // A direct link joins on arrival, once. If it fails the code stays in the
  // field so the student can correct it.
  useEffect(() => {
    if (codeFromLink && !autoSubmitted.current) {
      autoSubmitted.current = true;
      void submit(codeFromLink);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeFromLink]);

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    void submit(code);
  }

  return (
    <div className="auth-page">
      <PageHeader
        title={remembered > 0 ? 'Join another course' : 'Join your course'}
        description="Enter your class code to get started. This browser will remember your course."
      />

      {remembered > 0 && (
        <Callout tone="info">
          This browser already remembers {remembered === 1 ? 'a course' : `${remembered} courses`}.{' '}
          <Link to={roleHomePath('student')}>Go to your courses</Link>
        </Callout>
      )}

      <form className="auth-card" onSubmit={handleSubmit} noValidate>
        {error && (
          <Callout tone="danger" title="Couldn't join">
            {error}
          </Callout>
        )}
        <FormField label="Class code" hint="Six letters and numbers, for example 7K4P9X." required>
          {({ id, describedBy, invalid }) => (
            <input
              id={id}
              className="ui-input join-code-input"
              type="text"
              inputMode="text"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={12}
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              disabled={busy}
            />
          )}
        </FormField>
        <div className="auth-card__actions">
          <Button type="submit" variant="primary" loading={busy} loadingLabel="Joining…" iconRight="forward">
            Join
          </Button>
        </div>
        <p className="ui-text-xs ui-text-muted">
          No account, name or email. On another browser or device, just enter the
          code again.
        </p>
      </form>

      {!session.user && (
        <p className="ui-text-sm ui-text-muted">
          Instructor or administrator? <Link to={loginPath()}>Staff sign-in</Link>
        </p>
      )}
    </div>
  );
}
