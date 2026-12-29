import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchModelDelivery, retryModelDelivery, type ModelDelivery } from '../lib/modelDelivery';

export const DELIVERY_POLL_MS = 3000;

/**
 * Where the new version is, read for as long as the page is open.
 *
 * `onInstalled` is called once when the server says it is in place, so the
 * page can move on to checking the answers.
 */
export function useModelDelivery(courseId: string, onInstalled: () => void) {
  const [delivery, setDelivery] = useState<ModelDelivery | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  /** Installed a moment ago, and the page is about to move on. */
  const [justInstalled, setJustInstalled] = useState(false);
  const [turn, setTurn] = useState(0);
  const installed = useRef(onInstalled);
  useEffect(() => {
    installed.current = onInstalled;
  });

  useEffect(() => {
    let gone = false;
    let told = false;
    let timer: number | undefined;
    const again = () => {
      timer = window.setTimeout(() => (document.hidden ? again() : void read()), DELIVERY_POLL_MS);
    };
    const read = async () => {
      try {
        const next = await fetchModelDelivery(courseId);
        if (gone) return;
        setDelivery(next);
        setUnreachable(false);
        const first = next.state === 'installed' && !told;
        setJustInstalled(first);
        if (first) {
          told = true;
          installed.current();
        }
      } catch {
        if (gone) return;
        setUnreachable(true);
      }
      again();
    };
    void read();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [courseId, turn]);

  const tryAgain = useCallback(async () => {
    await retryModelDelivery(courseId).then(setDelivery, () => setUnreachable(true));
    setTurn((value) => value + 1);
  }, [courseId]);

  return { delivery, unreachable, justInstalled, tryAgain };
}
