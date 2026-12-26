import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { FormField } from '../../components/ui/FormField';
import { useSession } from '../../context/SessionContext';
import { joinCourse } from '../../lib/authApi';
import { ApiError } from '../../lib/httpClient';
import { loginPath, roleHomePath, studentCourseHomePath } from '../../lib/roleRoutes';
import { waitText } from '../../lib/waitText';

function refusalText(error: unknown): string {
  if (error instanceof ApiError && error.status === 429) {
    // The limit is shared by everyone on the same network, so the person
    // reading this may not have mistyped anything.
    return `Too many wrong codes were entered from your network. ${waitText(error.retryAfterSeconds)}`;
  }
  return error instanceof Error ? error.message : "That code isn't valid right now.";
}

/**
 * The student way in: type the code from the board and land in the course. A
 * link that already carries the code (`/join/7K4P9X`) submits itself. The
 * browser remembers every course it joins, so there is no name, email or account.
 */
export function JoinPage() {
  const { code: codeFromLink } = useParams<{ code?: string }>();
  const { session, refresh } = useSession();
  const remembered = session.participants.length;
  const navigate = useNavigate();
  const [code, setCode] = useState(codeFromLink ?? '');
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const autoSubmitted = useRef(false);

  async function submit(candidate: string) {
    const trimmed = candidate.trim();
    if (!trimmed) {
      setProblem('Enter the class code your instructor shared.');
      return;
    }
    setBusy(true);
    setProblem(undefined);
    try {
      const { courseId } = await joinCourse(trimmed);
      await refresh();
      navigate(studentCourseHomePath(courseId), { replace: true });
    } catch (error) {
      setProblem(refusalText(error));
    }
    setBusy(false);
  }

  // Once, on arrival. If it fails the code stays in the field to be corrected.
  useEffect(() => {
    if (codeFromLink && !autoSubmitted.current) {
      autoSubmitted.current = true;
      void submit(codeFromLink);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeFromLink]);

  return (
    <div className="door">
      <h1 className="ui-page-header__title">{remembered > 0 ? 'Join another course' : 'Join your course'}</h1>
      <p className="lead">You need no account, name or email.</p>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit(code);
        }}
      >
        <FormField label="Class code" hint="Six letters and numbers from your instructor." error={problem}>
          {({ id, describedBy, invalid }) => (
            <input
              id={id}
              className="door__code"
              autoComplete="off"
              autoCapitalize="characters"
              autoFocus
              spellCheck={false}
              maxLength={12}
              value={code}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              disabled={busy}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
            />
          )}
        </FormField>
        <Button type="submit" variant="primary" size="lg" loading={busy} loadingLabel="Joining…">
          Join
        </Button>
      </form>
      <p className="door__note">
        This browser remembers your courses. On another one, enter the code again.
        {remembered > 0 && (
          <>
            {' '}
            <Link to={roleHomePath('student')}>Go to your courses</Link>
          </>
        )}
      </p>
      {!session.user && (
        <p className="door__note">
          Do you teach here? <Link to={loginPath()}>Staff sign-in</Link>
        </p>
      )}
    </div>
  );
}
