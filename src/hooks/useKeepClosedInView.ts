import { useEffect } from 'react';

/**
 * Closing a long "more" part from the middle of it takes away everything under
 * the pointer. This puts its title back on the screen.
 */
export function useKeepClosedInView() {
  useEffect(() => {
    function onToggle(event: Event) {
      const part = event.target;
      if (part instanceof HTMLDetailsElement && !part.open && part.getBoundingClientRect().top < 0) {
        part.scrollIntoView();
      }
    }
    // The event does not bubble.
    document.addEventListener('toggle', onToggle, true);
    return () => document.removeEventListener('toggle', onToggle, true);
  }, []);
}
