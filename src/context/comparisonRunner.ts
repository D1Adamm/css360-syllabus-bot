import {
  generateBaseModel,
  generateFineTuned,
  generateFineTunedRag,
  generateRag,
  type RagGenerateSource,
} from '../lib/api';
import { GENERATION_BUSY_CODE, toUserMessage } from '../lib/errorMessages';
import { ApiError, type PlaceInLine } from '../lib/httpClient';
import type { Role } from './role';
import type { ModelKey } from '../types';
import { formatRagSourceLabels } from '../utils/ragSourceLabels';
import type { ComparisonRunResponse, SyllabusPassage } from './comparisonRun';

/**
 * The four requests one comparison makes, independent of any page.
 *
 * Lives outside React so a comparison belongs to the application, not to the
 * Compare page: the page can unmount while a student goes to Contribute and
 * the requests carry on, reporting each answer as it arrives.
 *
 * The control flow is the original compare page's, unchanged:
 *
 *   - Base and RAG run strictly in sequence — RAG only starts once Base has
 *     settled — because the backend serialises them on one CPU-bound model.
 *   - The two fine-tuned requests overlap with that chain.
 *   - A failure in one request never cancels another; RAG still runs when
 *     Base fails, and every answer is reported the moment it arrives.
 *   - All four carry one comparison id, so the backend's generation queue
 *     finishes this comparison before ones that began after it.
 *
 * Waiting in line
 * ---------------
 * The class server writes one answer at a time, so a whole class asking at once
 * has to take turns. "Not yet" from the backend is therefore not a failure:
 * the request is sent again with the same comparison id, which keeps the place
 * in line it had when the question was first asked. The student sees how many
 * people are ahead, and the answers arrive without anything being pressed.
 *
 * Stored answers
 * --------------
 * When staff have prepared a question, an approach's answer may come back from
 * the classroom answer cache in a few milliseconds. Three of the four requests
 * leave together, so three stored answers would land in the same instant and
 * the cards would all fill at once. A stored answer is therefore shown no
 * earlier than its card's `CACHED_REVEAL_MS` after the question was asked,
 * which fills the cards in order. An answer generated for this request is
 * never held back: it is shown the moment it arrives. Nothing else changes,
 * no request is added, and nothing on the card says where the answer came from.
 */

export type ApproachState =
  | { status: 'idle' }
  | { status: 'loading' }
  | {
      status: 'success';
      text: string;
      sources: string[];
      /** The syllabus text itself, for the answers that were given any. */
      passages?: SyllabusPassage[];
      /** Which model (and version) answered. Set only when the caller asked for it. */
      model?: string;
    }
  | { status: 'error'; message: string };

export type ApproachStates = Record<ModelKey, ApproachState>;

export const IDLE_STATES: ApproachStates = {
  base: { status: 'idle' },
  rag: { status: 'idle' },
  fineTuned: { status: 'idle' },
  fineTunedRag: { status: 'idle' },
};

export const LOADING_STATES: ApproachStates = {
  base: { status: 'loading' },
  rag: { status: 'loading' },
  fineTuned: { status: 'loading' },
  fineTunedRag: { status: 'loading' },
};

/**
 * The earliest a stored answer is shown, in milliseconds after the question
 * was asked, per card and in card order. Short on purpose: a prepared
 * comparison is complete in under two seconds.
 */
export const CACHED_REVEAL_MS: Record<ModelKey, number> = {
  base: 400,
  rag: 800,
  fineTuned: 1200,
  fineTunedRag: 1600,
};

/** After this long in line something is wrong, and the student is told so. */
export const MAX_IN_LINE_MS = 40 * 60 * 1000;
/** Lost connections in a row, while in line, before the student is told. */
const LOST_CONNECTIONS = 5;
/** When "not yet" came without saying when to ask again. */
const ASK_AGAIN_SECONDS = 10;

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Send a request until it is this comparison's turn. Any failure other than
 * "not yet" is thrown at once, and so is "not yet" after `MAX_IN_LINE_MS`.
 * Somebody already in line does not lose the place to a moment without Wi-Fi.
 */
async function whenItsTurn<T>(
  request: () => Promise<T>,
  { askedAt, signal, onLine }: { askedAt: number; signal?: AbortSignal; onLine?: (line: PlaceInLine) => void },
): Promise<T> {
  let inLine = false;
  let lost = 0;
  for (;;) {
    try {
      return await request();
    } catch (error) {
      if (
        signal?.aborted ||
        !(error instanceof ApiError) ||
        Date.now() - askedAt > MAX_IN_LINE_MS
      ) {
        throw error;
      }
      if (error.code === GENERATION_BUSY_CODE && error.line) {
        inLine = true;
        lost = 0;
        onLine?.(error.line);
      } else if (inLine && error.status === undefined && lost < LOST_CONNECTIONS) {
        lost += 1;
      } else {
        throw error;
      }
      // Up to a fifth longer, at random, so a class does not ask in step.
      const seconds = (error.retryAfterSeconds ?? ASK_AGAIN_SECONDS) * (1 + Math.random() / 5);
      await delay(seconds * 1000, signal);
      if (signal?.aborted) {
        throw error;
      }
    }
  }
}

export interface ConditionReporter {
  /** One condition settled, successfully or not. Called once per condition. */
  onSettled: (key: ModelKey, state: ApproachState, response: ComparisonRunResponse) => void;
  /** Where in line the comparison is. Called each time the backend says "not yet". */
  onLine?: (line: PlaceInLine) => void;
}

export interface RunOptions {
  /**
   * Whose wording a failed condition is reported in. The student pages (and
   * an administrator previewing them) use `student`; the staff question tab
   * uses the signed-in staff role.
   */
  audience?: Role;
  /** Report which model and version answered each condition (staff testing). */
  includeModel?: boolean;
  /** Answers that arrived before the page was reloaded. They are not asked for again. */
  already?: Partial<Record<ModelKey, ComparisonRunResponse>>;
  /** The id this comparison holds its place in line with. New when left out. */
  comparisonId?: string;
  /** Give the comparison up: nothing more is sent, and nothing more reported. */
  signal?: AbortSignal;
}

/** What a card shows for a response that has been received. */
export function stateOf(response: ComparisonRunResponse): ApproachState {
  return response.error
    ? { status: 'error', message: response.error }
    : {
        status: 'success',
        text: response.text,
        sources: response.sources ?? [],
        ...(response.passages ? { passages: response.passages } : {}),
      };
}

function passagesOf(sources: RagGenerateSource[], labels: string[]): SyllabusPassage[] {
  return sources.map((source, index) => ({
    label: labels[index] ?? source.sectionTitle,
    text: source.text,
  }));
}

export function answeredBy(model: string, version?: string | null): string {
  return version ? `${model} · ${version}` : model;
}

export function generateRunId(): string {
  return `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Ask all four conditions and resolve with every response once all have
 * settled. Never rejects: each condition's failure is reported as its own
 * state and carried in its response.
 */
export async function runFourConditions(
  courseId: string,
  question: string,
  reporter: ConditionReporter,
  {
    audience = 'student',
    includeModel = false,
    already = {},
    comparisonId = generateRunId(),
    signal,
  }: RunOptions = {},
): Promise<Record<ModelKey, ComparisonRunResponse>> {
  const responses: Record<ModelKey, ComparisonRunResponse> = {
    base: { text: '', error: null, sources: [] },
    rag: { text: '', error: null, sources: [] },
    fineTuned: { text: '', error: null, sources: [] },
    fineTunedRag: { text: '', error: null, sources: [] },
  };

  interface Settled {
    answer: string;
    sources?: string[];
    passages?: SyllabusPassage[];
    /** The model's name as the backend reported it. */
    model?: string | null;
    modelVersion?: string | null;
    engine?: string | null;
    /** Served from the classroom answer cache rather than generated now. */
    cached?: boolean;
    cacheEntryId?: string | null;
  }

  const askedAt = Date.now();

  const settle = async (key: ModelKey, request: () => Promise<Settled>) => {
    const received = already[key];
    if (received) {
      responses[key] = received;
      return;
    }
    if (signal?.aborted) {
      return;
    }
    try {
      const { answer, sources = [], passages, model, modelVersion, engine, cached, cacheEntryId } =
        await whenItsTurn(request, { askedAt, signal, onLine: reporter.onLine });
      if (signal?.aborted) {
        return;
      }
      if (cached === true) {
        // A stored answer: keep the cards filling in order (see the header).
        const remaining = CACHED_REVEAL_MS[key] - (Date.now() - askedAt);
        if (remaining > 0) {
          await delay(remaining);
        }
      }
      // The provenance is always recorded on the response — it is what a
      // rating stores — and only shown in the card when the caller asked.
      responses[key] = {
        text: answer,
        error: null,
        sources,
        ...(passages && passages.length > 0 ? { passages } : {}),
        model: model ?? null,
        modelVersion: modelVersion ?? null,
        engine: engine ?? null,
        ...(cacheEntryId ? { cacheEntryId, cached: cached === true } : {}),
      };
      reporter.onSettled(
        key,
        {
          ...stateOf(responses[key]),
          ...(includeModel && model ? { model: answeredBy(model, modelVersion) } : {}),
        } as ApproachState,
        responses[key],
      );
    } catch (error) {
      if (signal?.aborted) {
        return;
      }
      const message = toUserMessage(error, { audience, context: 'model-response' }).message;
      responses[key] = {
        text: '',
        error: message,
        sources: [],
        model: null,
        modelVersion: null,
        engine: null,
      };
      reporter.onSettled(key, { status: 'error', message }, responses[key]);
    }
  };

  const base = () =>
    settle('base', async () => {
      const result = await generateBaseModel(courseId, question, comparisonId, signal);
      return {
        answer: result.answer,
        model: result.model,
        cached: result.cached,
        cacheEntryId: result.cacheEntryId,
      };
    });
  const rag = () =>
    settle('rag', async () => {
      const result = await generateRag(courseId, question, undefined, comparisonId, signal);
      const sources = formatRagSourceLabels(result.sources);
      return {
        answer: result.answer,
        sources,
        passages: passagesOf(result.sources, sources),
        model: result.model,
        cached: result.cached,
        cacheEntryId: result.cacheEntryId,
      };
    });
  const fineTuned = () =>
    settle('fineTuned', async () => {
      const result = await generateFineTuned(courseId, question, comparisonId, signal);
      return {
        answer: result.answer,
        model: result.model,
        modelVersion: result.modelVersion,
        engine: result.engine,
        cached: result.cached,
        cacheEntryId: result.cacheEntryId,
      };
    });
  const fineTunedRag = () =>
    settle('fineTunedRag', async () => {
      const result = await generateFineTunedRag(courseId, question, undefined, comparisonId, signal);
      const sources = formatRagSourceLabels(result.sources);
      return {
        answer: result.answer,
        sources,
        passages: passagesOf(result.sources, sources),
        model: result.model,
        modelVersion: result.modelVersion,
        engine: result.engine,
        cached: result.cached,
        cacheEntryId: result.cacheEntryId,
      };
    });

  await Promise.all([
    (async () => {
      await base();
      await rag();
    })(),
    fineTuned(),
    fineTunedRag(),
  ]);
  return responses;
}
