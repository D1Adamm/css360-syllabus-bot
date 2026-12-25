import { useSyncExternalStore } from 'react';

/** Keep in step with the `820px` media queries in the stylesheets. */
const PHONE = '(max-width: 820px)';

function query(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(PHONE)
    : null;
}

/** For the few places where a phone needs different markup, not only different styles. */
export function useIsPhone(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const media = query();
      media?.addEventListener('change', onChange);
      return () => media?.removeEventListener('change', onChange);
    },
    () => query()?.matches ?? false,
    () => false,
  );
}
