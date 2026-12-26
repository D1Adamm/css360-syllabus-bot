import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from './Button';

export interface LongPartProps {
  title: string;
  /** What the button that opens the rest says. Left out when nothing is held back. */
  more?: string;
  children: (all: boolean) => React.ReactNode;
}

/**
 * A long list that starts short. Once it is open, its title and the button
 * that closes it stay at the top of the screen, however far down somebody is.
 */
export function LongPart({ title, more, children }: LongPartProps) {
  const [opened, setOpened] = useState(false);
  const all = opened && more !== undefined;
  const rootRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);

  function show(next: boolean) {
    // The button that was pressed goes away, so focus moves to the one that undoes it.
    flushSync(() => setOpened(next));
    (next ? closeRef : openRef).current?.focus({ preventScroll: true });
    if (!next && rootRef.current && rootRef.current.getBoundingClientRect().top < 0) {
      rootRef.current.scrollIntoView();
    }
  }

  return (
    <section ref={rootRef} className="long" aria-label={title}>
      <div className="long__top" data-open={all}>
        <h2 className="part-title">{title}</h2>
        {all && (
          <Button ref={closeRef} variant="secondary" onClick={() => show(false)}>
            Show fewer
          </Button>
        )}
      </div>
      {children(all)}
      {more && !all && (
        <p className="page-action">
          <Button ref={openRef} variant="secondary" onClick={() => show(true)}>
            {more}
          </Button>
        </p>
      )}
    </section>
  );
}
