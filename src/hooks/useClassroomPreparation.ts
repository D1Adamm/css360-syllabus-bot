import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchPreparationStatus,
  savePreparationSelection,
  startPreparation,
  stopPreparation,
  type PreparationStatus,
} from '../lib/classroomPreparation';
import { ApiError } from '../lib/httpClient';

export type ClassroomPreparationState =
  | { status: 'loading' }
  | { status: 'ready'; preparation: PreparationStatus }
  /** Could not read. Says nothing about what is or is not prepared. */
  | { status: 'unavailable'; message: string };

export interface UseClassroomPreparationResult {
  state: ClassroomPreparationState;
  /** True while a start, stop or selection save is on its way. */
  busy: boolean;
  /** True while a selection change is on its way to the server. */
  saving: boolean;
  /** The last action's failure, in plain words; cleared by the next action. */
  actionError: string | null;
  retry: () => void;
  start: () => void;
  stop: () => void;
  /** Make the selection exactly these questions, then start preparing them. */
  prepare: (seedIds: string[]) => void;
  /** Make the course's selection exactly these questions. */
  saveSelection: (seedIds: string[]) => void;
}

const GENERIC_FAILURE = 'Classroom answers could not be reached just now. Please try again in a moment.';

/**
 * What to tell staff when a request fails.
 *
 * A refusal (409) or a rejected selection (422) is the backend explaining
 * itself in a sentence written for this page, so it is shown as it is.
 * Anything else is an outage, which gets one calm sentence and no detail.
 */
export function describePreparationError(error: unknown): string {
  if (error instanceof ApiError && (error.status === 409 || error.status === 422) && error.message) {
    return error.message;
  }
  return GENERIC_FAILURE;
}

/** How long the page waits after one status read before the next, while a run is in progress. */
export const RUNNING_POLL_MS = 2500;

/**
 * One course's classroom preparation, read from the server.
 *
 * Nothing about a run lives here: the run belongs to the backend, so leaving
 * the page, refreshing it or opening it elsewhere shows the same thing. The
 * hook re-reads the status only while a run is in progress, and only once the
 * previous read has answered: a slow server is asked less often, never more.
 *
 * What is on screen only ever moves forward. Every change staff make, and
 * every answer that is shown, advances a version; a status read that was sent
 * before the latest change is dropped when it arrives, because it describes a
 * selection that no longer exists. Without this, a poll that left before a
 * click and returned after it put the old checkboxes back.
 *
 * Selection saves are "latest wins": each save replaces the whole selection,
 * so when checkboxes are clicked faster than the server answers, only the
 * newest selection is sent next and an older answer never overwrites a newer
 * choice on screen.
 */
export function useClassroomPreparation(courseId: string | null): UseClassroomPreparationResult {
  const [state, setState] = useState<ClassroomPreparationState>({ status: 'loading' });
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Guards against a response for a course that is no longer current.
  const generation = useRef(0);
  // Advances with every local change and every applied answer (see above).
  const version = useRef(0);
  const savingRef = useRef(false);
  const queuedSelection = useRef<string[] | null>(null);

  const show = useCallback((preparation: PreparationStatus) => {
    version.current += 1;
    setState({ status: 'ready', preparation });
  }, []);

  /** Read the status; show it only if nothing changed while it was on its way. */
  const read = useCallback(
    (id: string): Promise<void> => {
      const current = generation.current;
      const sentAt = version.current;
      return fetchPreparationStatus(id).then((preparation) => {
        if (generation.current === current && version.current === sentAt && !savingRef.current) {
          show(preparation);
        }
      });
    },
    [show],
  );

  useEffect(() => {
    generation.current += 1;
    const current = generation.current;
    queuedSelection.current = null;
    savingRef.current = false;
    setSaving(false);
    setBusy(false);
    setActionError(null);
    if (!courseId) {
      setState({ status: 'unavailable', message: 'No course selected.' });
      return;
    }
    setState({ status: 'loading' });
    fetchPreparationStatus(courseId)
      .then((preparation) => {
        if (generation.current === current) {
          show(preparation);
        }
      })
      .catch((error: unknown) => {
        if (generation.current === current) {
          setState({ status: 'unavailable', message: describePreparationError(error) });
        }
      });
  }, [courseId, attempt, show]);

  const running = state.status === 'ready' && state.preparation.running;

  useEffect(() => {
    if (!courseId || !running) {
      return undefined;
    }
    let stopped = false;
    let timer: number | undefined;
    const schedule = () => {
      timer = window.setTimeout(tick, RUNNING_POLL_MS);
    };
    const tick = () => {
      if (stopped) {
        return;
      }
      if (typeof document !== 'undefined' && document.hidden) {
        // A background tab asks nothing; it catches up when looked at again.
        schedule();
        return;
      }
      read(courseId)
        .catch(() => {
          // A missed poll is not worth a message; the next one will say.
        })
        .finally(() => {
          if (!stopped) {
            schedule();
          }
        });
    };
    schedule();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [courseId, running, read]);

  const act = useCallback(
    (request: (id: string) => Promise<PreparationStatus>) => {
      if (!courseId) {
        return;
      }
      const current = generation.current;
      version.current += 1;
      setBusy(true);
      setActionError(null);
      request(courseId)
        .then((preparation) => {
          if (generation.current === current) {
            show(preparation);
          }
        })
        .catch((error: unknown) => {
          if (generation.current === current) {
            setActionError(describePreparationError(error));
            // The refusal may be about a state this page had not seen yet.
            read(courseId).catch(() => undefined);
          }
        })
        .finally(() => {
          if (generation.current === current) {
            setBusy(false);
          }
        });
    },
    [courseId, read, show],
  );

  const start = useCallback(() => act(startPreparation), [act]);
  const stop = useCallback(() => act(stopPreparation), [act]);
  const prepare = useCallback(
    (seedIds: string[]) =>
      act(async (id) => {
        await savePreparationSelection(id, seedIds);
        return startPreparation(id);
      }),
    [act],
  );

  const sendSelection = useCallback(
    (seedIds: string[]) => {
      if (!courseId) {
        return;
      }
      const current = generation.current;
      savingRef.current = true;
      setSaving(true);
      setBusy(true);
      setActionError(null);
      savePreparationSelection(courseId, seedIds)
        .then((preparation) => {
          // Shown only when no newer choice is waiting to be sent.
          if (generation.current === current && queuedSelection.current === null) {
            show(preparation);
          }
        })
        .catch((error: unknown) => {
          if (generation.current !== current) {
            return;
          }
          queuedSelection.current = null;
          setActionError(describePreparationError(error));
          // Put the checkboxes back to what the server actually holds.
          savingRef.current = false;
          read(courseId).catch(() => undefined);
        })
        .finally(() => {
          if (generation.current !== current) {
            return;
          }
          const next = queuedSelection.current;
          queuedSelection.current = null;
          if (next !== null) {
            sendSelection(next);
          } else {
            savingRef.current = false;
            setSaving(false);
            setBusy(false);
          }
        });
    },
    [courseId, read, show],
  );

  const saveSelection = useCallback(
    (seedIds: string[]) => {
      // A status read already on its way describes the old selection.
      version.current += 1;
      // Show the choice at once; the server's answer confirms or corrects it.
      const chosen = new Set(seedIds);
      setState((previous) =>
        previous.status === 'ready'
          ? {
              status: 'ready',
              preparation: {
                ...previous.preparation,
                questions: previous.preparation.questions.map((question) => ({
                  ...question,
                  selected: chosen.has(question.seedId),
                })),
              },
            }
          : previous,
      );
      if (savingRef.current) {
        queuedSelection.current = seedIds;
      } else {
        sendSelection(seedIds);
      }
    },
    [sendSelection],
  );

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  return { state, busy, saving, actionError, retry, start, stop, prepare, saveSelection };
}
