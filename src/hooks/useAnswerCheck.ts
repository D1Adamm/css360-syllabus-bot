import { useCallback, useEffect, useState } from 'react';
import { fetchAnswerCheck, saveCheckQuestions, startAnswerCheck, type AnswerCheck } from '../lib/answerCheck';

export const CHECK_POLL_MS = 2500;

/**
 * Both versions' answers, read until they are all there.
 *
 * Opening the page is enough to have them made. The server makes them and
 * keeps going when the page is closed.
 */
export function useAnswerCheck(courseId: string) {
  const [check, setCheck] = useState<AnswerCheck | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [turn, setTurn] = useState(0);

  useEffect(() => {
    let gone = false;
    let timer: number | undefined;
    const again = () => {
      timer = window.setTimeout(() => (document.hidden ? again() : void read()), CHECK_POLL_MS);
    };
    const read = async () => {
      try {
        let next = await fetchAnswerCheck(courseId);
        if (gone) return;
        if (next.state === 'idle') {
          next = await startAnswerCheck(courseId);
          if (gone) return;
        }
        setCheck(next);
        setUnreachable(false);
        if (next.state === 'running' || next.state === 'idle') again();
      } catch {
        if (!gone) setUnreachable(true);
      }
    };
    void read();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [courseId, turn]);

  const readAgain = useCallback(() => setTurn((value) => value + 1), []);

  const tryAgain = useCallback(async () => {
    await startAnswerCheck(courseId).catch(() => undefined);
    readAgain();
  }, [courseId, readAgain]);

  /** Rejects when it could not be saved, so the form can say so and keep what was typed. */
  const save = useCallback(
    async (questions: string[]) => {
      setCheck(await saveCheckQuestions(courseId, questions));
      await tryAgain();
    },
    [courseId, tryAgain],
  );

  return { check, unreachable, tryAgain, save };
}
