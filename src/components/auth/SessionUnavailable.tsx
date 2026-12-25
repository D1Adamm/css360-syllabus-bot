import { useState } from 'react';
import { useSession } from '../../context/SessionContext';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';

export const SESSION_UNAVAILABLE_TITLE = 'Could not check your sign-in';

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
    <Callout
      tone="warning"
      title={SESSION_UNAVAILABLE_TITLE}
      actions={
        <Button variant="primary" onClick={retry} disabled={checking}>
          {checking ? 'Checking…' : 'Try again'}
        </Button>
      }
    >
      The server did not answer in time. You have not been signed out; try again in a moment.
    </Callout>
  );
}
