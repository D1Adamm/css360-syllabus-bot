import { useCallback, useEffect, useRef, useState } from 'react';
import { getCourseActivity } from '../lib/dbApi';
import { listStudentInvites, type StudentInvite } from '../lib/inviteApi';

/** How often the joined and rated counts are read again while the page is looked at. */
export const LIVE_MS = 10_000;

export type ClassCodeState =
  | { status: 'loading' }
  | { status: 'error' }
  | {
      status: 'ready';
      /** The code students can use now. */
      active: StudentInvite | null;
      /** Students who joined, with this code or an earlier one. */
      joined: number;
      /** Null when only the ratings could not be counted. */
      ratings: number | null;
    };

/**
 * The class code, and how many students joined and rated.
 *
 * With `live`, the counts keep up during class. A failed later read keeps the
 * last answer on screen: a dropped connection does not take the code away.
 */
export function useClassCode(courseId: string, live = false) {
  const [state, setState] = useState<ClassCodeState>({ status: 'loading' });
  const turn = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const [{ invites }, activity] = await Promise.all([
        listStudentInvites(courseId),
        getCourseActivity(courseId).catch(() => null),
      ]);
      if (mine === turn.current) {
        setState({
          status: 'ready',
          active: invites.find((invite) => invite.status === 'active') ?? null,
          joined: invites.reduce((sum, invite) => sum + invite.participantCount, 0),
          ratings: activity?.evaluations ?? null,
        });
      }
    } catch {
      if (mine === turn.current) {
        setState((current) => (current.status === 'ready' ? current : { status: 'error' }));
      }
    }
  }, [courseId]);

  useEffect(() => {
    setState({ status: 'loading' });
    void refresh();
    return () => {
      turn.current += 1;
    };
  }, [refresh]);

  useEffect(() => {
    if (!live) {
      return;
    }
    const timer = setInterval(() => {
      if (!document.hidden) {
        void refresh();
      }
    }, LIVE_MS);
    return () => clearInterval(timer);
  }, [live, refresh]);

  return { state, refresh };
}
