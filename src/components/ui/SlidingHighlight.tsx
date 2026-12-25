import { useLayoutEffect, useRef } from 'react';

export interface SlidingHighlightProps {
  /** Changes whenever another item becomes the current one. */
  watch: string;
}

/**
 * The highlight behind the current item of a menu or a set of tabs.
 *
 * Render it inside a positioned container, before the items. It finds the item
 * marked `data-current="true"` and slides there when `watch` changes. A change
 * of size (fonts loading, a rotated phone) moves it without sliding.
 */
export function SlidingHighlight({ watch }: SlidingHighlightProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);

  useLayoutEffect(() => {
    const highlight = ref.current;
    const container = highlight?.parentElement;
    if (!highlight || !container) {
      return;
    }

    const fontsPending = document.fonts?.status === 'loading';

    function place(slide: boolean) {
      const current = container!.querySelector<HTMLElement>('[data-current="true"]');
      if (!current) {
        highlight!.style.opacity = '0';
        placed.current = false;
        return;
      }
      const from = container!.getBoundingClientRect();
      const to = current.getBoundingClientRect();
      if (!slide || !placed.current) {
        highlight!.style.transition = 'none';
      }
      highlight!.style.opacity = '1';
      highlight!.style.width = `${to.width}px`;
      highlight!.style.height = `${to.height}px`;
      highlight!.style.transform =
        `translate(${to.left - from.left - container!.clientLeft + container!.scrollLeft}px, ` +
        `${to.top - from.top - container!.clientTop + container!.scrollTop}px)`;
      void highlight!.offsetWidth; // apply before transitions come back
      highlight!.style.transition = '';
      placed.current = true;
    }

    place(true);
    let gone = false;
    // The web font changes the width of the words when it arrives.
    void document.fonts?.ready.then(() => {
      if (!gone && fontsPending) {
        place(false);
      }
    });
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        gone = true;
      };
    }
    // The observer reports once on attaching, which would cut the slide short.
    let first = true;
    const observer = new ResizeObserver(() => {
      if (first) {
        first = false;
        return;
      }
      place(false);
    });
    observer.observe(container);
    return () => {
      gone = true;
      observer.disconnect();
    };
  }, [watch]);

  return <span ref={ref} className="ui-highlight" aria-hidden="true" />;
}
