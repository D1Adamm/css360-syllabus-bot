import { useId, useState } from 'react';
import { usePopup } from '../components/ui/usePopup';
import type { UserSession } from '../lib/authApi';
import { ChangePasswordDialog } from './ChangePasswordDialog';

export interface AccountMenuProps {
  user: UserSession;
  onSignOut: () => void;
}

/** Who is signed in, at the bottom of the menu, with the two things they can do about it. */
export function AccountMenu({ user, onSignOut }: AccountMenuProps) {
  const { open, setOpen, rootRef, buttonRef } = usePopup();
  const [changing, setChanging] = useState(false);
  const popupId = useId();
  const name = user.displayName || user.email;

  return (
    <div className="account" ref={rootRef}>
      <div id={popupId} className="popup account__popup" data-open={open} inert={!open}>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            setChanging(true);
          }}
        >
          Change password
        </button>
        <button type="button" onClick={onSignOut}>
          Sign out
        </button>
      </div>
      <button
        ref={buttonRef}
        type="button"
        className="account__button"
        aria-expanded={open}
        aria-controls={popupId}
        title={user.email}
        onClick={() => setOpen(!open)}
      >
        <span className="account__initial" aria-hidden="true">
          {name.trim().charAt(0).toUpperCase()}
        </span>
        <span className="account__who">
          <span className="account__name">{name}</span>
          <span>{user.role === 'admin' ? 'Admin' : 'Professor'}</span>
        </span>
      </button>
      {changing && (
        <ChangePasswordDialog
          onClose={() => {
            setChanging(false);
            buttonRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}
