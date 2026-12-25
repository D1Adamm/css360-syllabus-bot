import { useEffect, useState } from 'react';
import {
  createStudentInvite,
  joinLinkUrl,
  joinPageUrl,
  revokeStudentInvite,
  type StudentInvite,
} from '../../lib/inviteApi';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Icon } from '../ui/Icon';

function CopyButton({ text, children }: { text: string; children: string }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  useEffect(() => {
    if (copied) {
      const timer = setTimeout(() => setCopied(null), 2500);
      return () => clearTimeout(timer);
    }
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('yes');
    } catch {
      setCopied('no');
    }
  }
  return (
    <Button iconLeft="copy" onClick={() => void copy()}>
      {copied === 'yes' ? 'Copied' : copied === 'no' ? 'Copy it by hand' : children}
    </Button>
  );
}

/** What goes on the board: the address, and the code big enough to read from the back. */
export function JoinBoard({
  courseId,
  active,
  onChanged,
}: {
  courseId: string;
  active: StudentInvite | null;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState<'new' | 'off' | null>(null);

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      await onChanged();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'That did not work. Try again in a moment.');
    }
    setBusy(false);
    setAsking(null);
  }

  const { origin } = window.location;

  return (
    <section className="card" aria-labelledby="join-title">
      <h2 id="join-title">How students join</h2>
      {active ? (
        <>
          <dl className="board">
            <div>
              <dt>Go to</dt>
              <dd>{joinPageUrl(origin).replace(/^https?:\/\//, '')}</dd>
            </div>
            <div>
              <dt>Enter this code</dt>
              <dd className="board__code" aria-label={active.code.split('').join(' ')}>
                {active.code}
              </dd>
            </div>
          </dl>
          <div className="card__actions">
            <CopyButton text={joinLinkUrl(origin, active.code)}>Copy link</CopyButton>
            <CopyButton text={active.code}>Copy code</CopyButton>
          </div>
          <details className="more">
            <summary>
              <Icon name="next" size={16} />
              Change code
            </summary>
            <div className="more__body">
              <p>Students who already joined keep their access.</p>
              <div className="card__actions">
                <Button disabled={busy} onClick={() => setAsking('new')}>
                  Make a new code
                </Button>
                <Button disabled={busy} onClick={() => setAsking('off')}>
                  Turn this code off
                </Button>
              </div>
            </div>
          </details>
        </>
      ) : (
        <>
          <p className="card__lead">Make one code and put it on the board. Students need no account, name or email.</p>
          <div className="card__actions">
            <Button variant="primary" loading={busy} loadingLabel="Creating…" onClick={() => void run(() => createStudentInvite(courseId))}>
              Create class code
            </Button>
          </div>
        </>
      )}
      <p className="problem" role="alert">
        {problem}
      </p>

      <ConfirmDialog
        open={asking === 'new'}
        title="Make a new class code?"
        description="The current code stops working. Change it on the board and in any link you shared."
        confirmLabel="Make a new code"
        busy={busy}
        onCancel={() => setAsking(null)}
        onConfirm={() => void run(() => createStudentInvite(courseId, { replaceExisting: true }))}
      />
      <ConfirmDialog
        open={asking === 'off'}
        tone="danger"
        title="Turn this class code off?"
        description="Nobody new can join until you make another one."
        confirmLabel="Turn it off"
        busy={busy}
        onCancel={() => setAsking(null)}
        onConfirm={() => active && void run(() => revokeStudentInvite(courseId, active.invitationId))}
      />
    </section>
  );
}
