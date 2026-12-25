import { useEffect, useState } from 'react';
import { fetchModelCheck, type ModelCheck } from '../lib/classroomPreparation';

const AGAIN_MS = 60_000;

export type ModelCheckState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; check: ModelCheck };

/** Whether the class can get Fine-Tuned answers right now, asked again every minute. */
export function useModelCheck(courseId: string): ModelCheckState {
  const [state, setState] = useState<ModelCheckState>({ status: 'loading' });

  useEffect(() => {
    let gone = false;
    const read = () =>
      fetchModelCheck(courseId).then(
        (check) => !gone && setState({ status: 'ready', check }),
        () => !gone && setState({ status: 'error' }),
      );
    setState({ status: 'loading' });
    void read();
    const timer = setInterval(() => !document.hidden && void read(), AGAIN_MS);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [courseId]);

  return state;
}
