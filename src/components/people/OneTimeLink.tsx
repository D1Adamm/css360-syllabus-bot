import { invitationLinkUrl, type CreatedInvitation } from '../../lib/adminPeopleApi';
import { CopyButton } from '../ui/CopyButton';

export function whenText(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

/**
 * A link that sets a password. It is in the answer that made it and nowhere
 * else, so closing this means making another one.
 */
export function OneTimeLink({ created }: { created: CreatedInvitation }) {
  const link = invitationLinkUrl(window.location.origin, created.path);
  return (
    <div className="one-time">
      <p>
        Send this link yourself. It is shown only now and works once
        {created.expiresAt && `, until ${whenText(created.expiresAt)}`}.
      </p>
      <code>{link}</code>
      <CopyButton text={link} variant="primary">
        Copy link
      </CopyButton>
    </div>
  );
}
