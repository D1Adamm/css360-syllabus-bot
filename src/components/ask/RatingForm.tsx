import { useEffect, useId, useRef, useState } from 'react';
import { snapshotOf, type ComparisonRun } from '../../context/comparisonRun';
import { useComparisonRunStore } from '../../context/ComparisonRunContext';
import { useAdminPreview } from '../../context/AdminPreviewContext';
import { useEvaluations } from '../../hooks/useEvaluations';
import { ApiError } from '../../lib/api';
import { EVALUATION_ALREADY_RECORDED_CODE, toUserMessage } from '../../lib/errorMessages';
import type { EvaluationRecord, ModelKey } from '../../types';
import { generateEvaluationId } from '../../utils/evaluationUtils';
import { APPROACHES, type ApproachCopy } from '../compare/approaches';
import { Button } from '../ui/Button';
import { FormOutcome } from '../ui/FormOutcome';
import { Icon } from '../ui/Icon';

const COMMENT_MAX_LENGTH = 1000;

/*
 * What a student is asked, and nothing more: accuracy, overall preference,
 * claims the syllabus does not support, and whatever they want to add.
 * `mostHelpful`, `mostConcise` and `bestGrounded` are retired from the form, not
 * from the data: records that carry them keep them and keep aggregating.
 */
export interface RatingDraft {
  mostAccurate: ModelKey | '';
  preferredModel: ModelKey | '';
  hallucinationFlags: ModelKey[];
  comment: string;
}

const EMPTY: RatingDraft = {
  mostAccurate: '',
  preferredModel: '',
  hallucinationFlags: [],
  comment: '',
};

function draftKey(runId: string): string {
  return `sml.rating.${runId}`;
}

function readDraft(runId: string): RatingDraft {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(draftKey(runId)) ?? 'null');
    return stored && typeof stored === 'object' ? { ...EMPTY, ...stored } : EMPTY;
  } catch {
    return EMPTY;
  }
}

function writeDraft(runId: string, draft: RatingDraft | null) {
  try {
    if (draft) {
      window.sessionStorage.setItem(draftKey(runId), JSON.stringify(draft));
    } else {
      window.sessionStorage.removeItem(draftKey(runId));
    }
  } catch {
    // Best effort: the choices on screen still work.
  }
}

/** An approach that could not answer cannot be chosen. The backend applies the same rule. */
export function unanswered(run: ComparisonRun): ModelKey[] {
  return APPROACHES.filter(({ key }) => {
    const response = run.responses[key];
    return Boolean(response?.error) || !response?.text?.trim();
  }).map(({ key }) => key);
}

export interface Rating {
  draft: RatingDraft;
  change: (patch: Partial<RatingDraft>) => void;
  /** Something was chosen or typed, and not submitted. */
  started: boolean;
  submit: () => Promise<void>;
  saving: boolean;
  /** Which questions still need an answer, after a try at submitting. */
  missing: ('mostAccurate' | 'preferredModel')[];
  problem: string | null;
  /** Saved just now, or already rated before. */
  done: 'saved' | 'preview' | 'earlier' | null;
}

/**
 * One rating of one comparison.
 *
 * `run` is null until every answer is in. Everything here starts again when the
 * run changes, so choices can never outlive the answers they were made about.
 * What has been chosen survives a reload and a trip to another page; it goes
 * when the rating is saved.
 */
export function useRating(courseId: string, run: ComparisonRun | null): Rating {
  const preview = useAdminPreview();
  const { markRated } = useComparisonRunStore();
  const { saving, saveError, addEvaluation, clearSaveError } = useEvaluations();
  const onScreen = useRef<string | null>(null);
  useEffect(() => {
    onScreen.current = run?.runId ?? null;
  });
  const [runId, setRunId] = useState(run?.runId ?? null);
  const [draft, setDraft] = useState<RatingDraft>(() => (run ? readDraft(run.runId) : EMPTY));
  const [tried, setTried] = useState(false);
  const [done, setDone] = useState<Rating['done']>(run?.ratedAt ? 'earlier' : null);

  if ((run?.runId ?? null) !== runId) {
    setRunId(run?.runId ?? null);
    setDraft(run ? readDraft(run.runId) : EMPTY);
    setTried(false);
    setDone(run?.ratedAt ? 'earlier' : null);
  }

  function change(patch: Partial<RatingDraft>) {
    if (!run) {
      return;
    }
    const next = { ...draft, ...patch };
    setDraft(next);
    writeDraft(run.runId, next);
    clearSaveError();
  }

  const missing = (['mostAccurate', 'preferredModel'] as const).filter((key) => !draft[key]);

  async function submit() {
    setTried(true);
    if (!run || missing.length > 0 || saving) {
      return;
    }
    const evaluation: EvaluationRecord = {
      id: generateEvaluationId(),
      comparisonId: run.matchedComparisonId ?? `question-${run.runId}`,
      mostAccurate: draft.mostAccurate as ModelKey,
      preferredModel: draft.preferredModel as ModelKey,
      hallucinationFlags: draft.hallucinationFlags,
      comment: draft.comment.trim() || undefined,
      createdAt: new Date().toISOString(),
      runId: run.runId,
      questionText: run.question,
      courseId: run.courseId,
      // The answers being rated, with the model and version that produced
      // each, so the rating stays readable after the run leaves this tab and
      // after the course's active version changes.
      responses: {
        base: snapshotOf(run.responses.base),
        rag: snapshotOf(run.responses.rag),
        fineTuned: snapshotOf(run.responses.fineTuned),
        fineTunedRag: snapshotOf(run.responses.fineTunedRag),
      },
    };
    clearSaveError();
    try {
      const saved = await addEvaluation(evaluation);
      if (!preview) {
        // A preview stores nothing, so there is nothing to have rated twice.
        markRated(courseId, run.runId, saved?.id ?? evaluation.id);
      }
      writeDraft(run.runId, null);
      if (onScreen.current === run.runId) {
        setDone(preview ? 'preview' : 'saved');
      }
    } catch (error) {
      if (error instanceof ApiError && error.code === EVALUATION_ALREADY_RECORDED_CODE) {
        // The backend already has this participant's rating of this run: a
        // second tab, or a retry after a slow save. Not an error to show.
        clearSaveError();
        writeDraft(run.runId, null);
        markRated(courseId, run.runId, null);
        if (onScreen.current === run.runId) {
          setDone('earlier');
        }
      }
    }
  }

  return {
    draft,
    change,
    started:
      done === null &&
      Boolean(
        draft.mostAccurate ||
          draft.preferredModel ||
          draft.hallucinationFlags.length > 0 ||
          draft.comment.trim(),
      ),
    submit,
    saving,
    missing: tried ? missing : [],
    problem: saveError
      ? toUserMessage(new Error(saveError), { audience: 'student', context: 'evaluation-save' })
          .message
      : null,
    done,
  };
}

/** The choices under one answer. */
export function RatingChoices({
  approach,
  rating,
  unavailable,
  name,
}: {
  approach: ApproachCopy;
  rating: Rating;
  unavailable: boolean;
  /** Shared by the four answers, so choosing one lets go of the other. */
  name: string;
}) {
  const { draft, change, saving, done, missing } = rating;
  const flagged = draft.hallucinationFlags.includes(approach.key);
  const disabled = saving || done !== null;
  if (unavailable) {
    return null;
  }
  return (
    <div className="marks">
      <Mark
        type="radio"
        name={`${name}-accurate`}
        label="Most accurate"
        of={approach.label}
        checked={draft.mostAccurate === approach.key}
        disabled={disabled}
        invalid={missing.includes('mostAccurate')}
        onChange={() => change({ mostAccurate: approach.key })}
      />
      <Mark
        type="radio"
        name={`${name}-preferred`}
        label="Prefer overall"
        of={approach.label}
        checked={draft.preferredModel === approach.key}
        disabled={disabled}
        invalid={missing.includes('preferredModel')}
        onChange={() => change({ preferredModel: approach.key })}
      />
      <Mark
        type="checkbox"
        name={`${name}-unsupported`}
        label="Says something not in the syllabus"
        of={approach.label}
        checked={flagged}
        disabled={disabled}
        onChange={() =>
          change({
            hallucinationFlags: flagged
              ? draft.hallucinationFlags.filter((key) => key !== approach.key)
              : [...draft.hallucinationFlags, approach.key],
          })
        }
      />
    </div>
  );
}

interface MarkProps {
  type: 'radio' | 'checkbox';
  name: string;
  label: string;
  /** The answer it is about, for someone who hears the choices one by one. */
  of: string;
  checked: boolean;
  disabled: boolean;
  invalid?: boolean;
  onChange: () => void;
}

function Mark({ type, name, label, of, checked, disabled, invalid, onChange }: MarkProps) {
  return (
    <label className="mark">
      <input
        type={type}
        name={name}
        checked={checked}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        onChange={onChange}
      />
      <span>
        {label}
        <span className="ui-visually-hidden">: {of}</span>
      </span>
      <Icon name="success" size={16} strokeWidth={2.6} />
    </label>
  );
}

const MISSING_WORDS = {
  mostAccurate: 'the most accurate answer',
  preferredModel: 'the answer you prefer overall',
} as const;

/** The comment, Submit, and what happened to the rating. */
export function RatingEnd({ rating, onAskAnother }: { rating: Rating; onAskAnother: () => void }) {
  const commentId = useId();
  const thanksRef = useRef<HTMLHeadingElement>(null);
  const { draft, change, saving, missing, problem, done } = rating;
  const justDone = done === 'saved' || done === 'preview';

  // Submit goes away with the form, so its focus moves to what replaced it.
  useEffect(() => {
    if (justDone) {
      thanksRef.current?.focus({ preventScroll: true });
    }
  }, [justDone]);

  if (done) {
    const [title, text] = {
      saved: ['Thanks, your rating is saved', 'Ask another question to compare again.'],
      preview: [
        'This is where a student is thanked',
        'Your rating was checked like a student’s, and not saved.',
      ],
      earlier: ['You already rated these answers', 'Ask another question to compare again.'],
    }[done];
    return (
      <div className="rating-end rating-end--done">
        <div>
          <h2 ref={thanksRef} tabIndex={-1}>
            {title}
          </h2>
          <p>{text}</p>
        </div>
        <Button variant="primary" size="lg" onClick={onAskAnother}>
          Ask another question
        </Button>
      </div>
    );
  }

  return (
    <div className="rating-end">
      <label htmlFor={commentId}>Anything else? (optional)</label>
      <textarea
        id={commentId}
        rows={1}
        value={draft.comment}
        maxLength={COMMENT_MAX_LENGTH}
        disabled={saving}
        placeholder="What made one answer better?"
        onChange={(event) => change({ comment: event.target.value })}
      />
      <Button type="submit" variant="primary" size="lg" loading={saving} loadingLabel="Saving…">
        Submit rating
      </Button>
      <FormOutcome busy={saving}>
        {missing.length > 0 ? (
          <p className="rating-end__problem" role="alert">
            Choose {missing.map((key) => MISSING_WORDS[key]).join(' and ')} first.
          </p>
        ) : problem ? (
          <p className="rating-end__problem" role="alert">
            Your rating was not saved. {problem}
          </p>
        ) : null}
      </FormOutcome>
      <p className="rating-end__note">Ratings are anonymous.</p>
    </div>
  );
}
