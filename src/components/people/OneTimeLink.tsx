import { invitationLinkUrl, type CreatedInvitation } from '../../lib/adminPeopleApi';
import { Button } from '../ui/Button';
import { CopyButton } from '../ui/CopyButton';

export function whenText(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

/**
 * A link that sets a password. It is in the answer that made it and nowhere
 * else, so closing this means making another one.
 */
export function OneTimeLink({ created, onDone }: { created: CreatedInvitation; onDone: () => void }) {
  const link = invitationLinkUrl(window.location.origin, created.path);
  return (
    <div className="one-time">
      <p>
        Send this link yourself. It is shown only now and works once
        {created.expiresAt && `, until ${whenText(created.expiresAt)}`}.
      </p>
      <code>{link}</code>
      <div className="card__actions">
        <CopyButton text={link} variant="primary">
          Copy link
        </CopyButton>
        <Button variant="ghost" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
