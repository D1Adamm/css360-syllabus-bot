import { useEffect, useRef } from 'react';

/**
 * The result of pressing a button, kept where the person is looking.
 *
 * Put it beside the button, above it in a form. A message at the top of a long form is off
 * the screen on a phone, so a failed save looked exactly like nothing having
 * happened. It is also scrolled to when it appears, because a form that clears
 * itself on success gets shorter and can carry the message off the screen.
 */
export function FormOutcome({
  busy,
  children,
}: {
  /** The save is still running; the outcome is shown again when it ends. */
  busy: boolean;
  children?: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = Boolean(children) && !busy;

  useEffect(() => {
    // Guarded because jsdom has no scrollIntoView.
    if (shown && typeof ref.current?.scrollIntoView === 'function') {
      ref.current.scrollIntoView({ block: 'nearest' });
    }
  }, [shown]);

  return children ? (
    <div ref={ref} className="ui-form-outcome">
      {children}
    </div>
  ) : null;
}
