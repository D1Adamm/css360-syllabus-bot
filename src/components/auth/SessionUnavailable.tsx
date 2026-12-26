import { useState } from 'react';
import { useSession } from '../../context/SessionContext';
import { ProblemPage } from '../ProblemPage';
import { Button } from '../ui/Button';

export const SESSION_UNAVAILABLE_TITLE = 'The server did not answer';

/**
 * Shown when the session check got no answer at all (a timeout, the network,
 * the server failing). That says nothing about who is signed in, so the page
 * stays where it is and offers to try again instead of sending anyone to the
 * sign-in page they do not need.
 */
export function SessionUnavailable() {
  const { refresh } = useSession();
  const [checking, setChecking] = useState(false);

  const retry = () => {
    setChecking(true);
    void refresh().finally(() => setChecking(false));
  };

  return (
    <div role="alert">
      <ProblemPage title={SESSION_UNAVAILABLE_TITLE} message="You have not been signed out. Try again in a moment.">
        <Button variant="primary" onClick={retry} loading={checking} loadingLabel="Checking…">
          Try again
        </Button>
      </ProblemPage>
    </div>
  );
}
