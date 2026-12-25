import { useEffect, useId, useRef, useState } from 'react';
import { APPROACHES } from '../../components/compare/approaches';
import { CriterionRow } from '../../components/evaluate/CriterionRow';
import { ResponseStrip } from '../../components/evaluate/ResponseStrip';
import { Button, LinkButton } from '../../components/ui/Button';
import { Callout } from '../../components/ui/Callout';
import { EmptyState } from '../../components/ui/EmptyState';
import { FormOutcome } from '../../components/ui/FormOutcome';
import { PageHeader } from '../../components/ui/PageHeader';
import { useAdminPreview } from '../../context/AdminPreviewContext';
import { snapshotOf, type ComparisonRun } from '../../context/comparisonRun';
import { useCourseId } from '../../context/CourseContext';
import { useComparisonRunStore } from '../../context/ComparisonRunContext';
import { useEvaluations } from '../../hooks/useEvaluations';
import { ApiError } from '../../lib/api';
import { EVALUATION_ALREADY_RECORDED_CODE, toUserMessage } from '../../lib/errorMessages';
import { studentCoursePath } from '../../lib/roleRoutes';
import type { EvaluationRecord, ModelKey } from '../../types';
import { generateEvaluationId } from '../../utils/evaluationUtils';

/*
 * What a student is asked, and nothing more.
 *
 * The form used to ask five single-choice questions: accuracy, helpfulness,
 * concision, closeness to the syllabus, and overall preference. Answering the
 * same four responses five times over is enough friction that a rating stops
 * getting finished, and three of those five did not bear on the question this
 * project exists to answer — whether retrieval and fine-tuning improve syllabus
 * QA. Accuracy, overall preference, unsupported claims, and whatever the
 * student wants to say do.
 *
 * `mostHelpful`, `mostConcise` and `bestGrounded` are retired from the form,
 * not from the data. Records that carry them keep them and keep aggregating.
 */
const CRITERIA = [
  { key: 'mostAccurate' as const, legend: 'Which answer was most accurate?' },
  { key: 'preferredModel' as const, legend: 'Which answer would you prefer overall?' },
];

type CriterionKey = (typeof CRITERIA)[number]['key'];

const COMMENT_MAX_LENGTH = 1000;

interface FormValues {
  mostAccurate: ModelKey | '';
  preferredModel: ModelKey | '';
  hallucinationFlags: ModelKey[];
  comment: string;
}

const INITIAL_VALUES: FormValues = {
  mostAccurate: '',
  preferredModel: '',
  hallucinationFlags: [],
  comment: '',
};

type FormErrors = Partial<Record<CriterionKey | 'comment', string>>;

/**
 * Holds one comparison on screen until the student is finished with it.
 *
 * Comparisons finish in the background, and the store only keeps the latest
 * one. Reading that directly swapped the question and its four answers under a
 * student part-way through rating, while their choices stayed: Submit then
 * saved a rating of the first question against the second. So the comparison
 * the page opened with is held here, and a newer one is offered, never swapped
 * in. The form is keyed by the comparison it rates, so choices cannot outlive it.
 */
export function EvaluatePage() {
  const courseId = useCourseId();
  const { getRun } = useComparisonRunStore();
  const latest = getRun(courseId);
  const [opened, setOpened] = useState<ComparisonRun | null>(latest);

  const held = opened?.courseId === courseId ? opened : null;
  if (!held && latest) {
    setOpened(latest);
  }

  // The stored copy of the same comparison is the one that knows it was rated.
  const topRef = useRef<HTMLDivElement>(null);
  const run = held && held.runId !== latest?.runId ? held : latest;
  const newer = run && latest && latest.runId !== run.runId && !latest.ratedAt ? latest : null;

  if (!run) {
    return (
      <div className="ui-stack ui-stack--loose">
        <PageHeader
          title="Evaluate Responses"
          description="Rate the responses to a course question."
        />
        <EmptyState
          size="full"
          illustration="contribute"
          title="Nothing to evaluate yet"
          description="Ask a question on Compare first. The four answers you get there are what you'll rate here."
          action={
            <LinkButton
              to={studentCoursePath(courseId, 'compare')}
              variant="primary"
              iconRight="forward"
            >
              Go to Compare
            </LinkButton>
          }
        />
      </div>
    );
  }

  return (
    <div ref={topRef} tabIndex={-1} className="evaluate">
      <RateComparison
        key={run.runId}
        run={run}
        newer={newer}
        onOpenNewer={() => {
          setOpened(newer);
          // The button pressed goes away with the old form.
          topRef.current?.focus({ preventScroll: true });
          window.scrollTo({ top: 0 });
        }}
      />
    </div>
  );
}

interface RateComparisonProps {
  run: ComparisonRun;
  /** An unrated comparison that finished while this one was on screen. */
  newer: ComparisonRun | null;
  onOpenNewer: () => void;
}

/**
 * Rates the four responses the student just saw.
 *
 * The run comes from `ComparisonRunContext`, not from the bundled example
 * data, so what is rated is exactly what Compare generated. When the question
 * matched a predefined example the rating keeps that id — which is what
 * results aggregation has always grouped on, so older records are unaffected.
 * Free-text questions store a synthetic id plus the wording, and aggregation
 * falls back to that wording.
 */
function RateComparison({ run, newer, onOpenNewer }: RateComparisonProps) {
  const courseId = useCourseId();
  // An administrator's preview: the rating is submitted, validated, and not
  // stored — `useEvaluations` sends it to the preview route. The copy here
  // says so at the point of action; the shell's banner says so throughout.
  const preview = useAdminPreview();
  const formId = useId();
  const { clearRun, markRated } = useComparisonRunStore();
  const { saving, saveError, addEvaluation, clearSaveError } = useEvaluations();

  // The backend already had a rating of this run. Kept here as well as on the
  // stored run, which by then may be a newer comparison `markRated` must skip.
  const [refusedAsRated, setRefusedAsRated] = useState(false);
  // Rated earlier this session (or the backend said so): the form is not
  // shown again. One rating per comparison is a research constraint, not a
  // UI preference — see `db_evaluations.create_evaluation`.
  const alreadyRated = Boolean(run.ratedAt) || refusedAsRated;

  const [values, setValues] = useState<FormValues>(INITIAL_VALUES);
  const [errors, setErrors] = useState<FormErrors>({});
  const [submitted, setSubmitted] = useState(false);
  const firstErrorRef = useRef<HTMLFieldSetElement>(null);

  useEffect(() => {
    if (Object.keys(errors).length > 0) {
      firstErrorRef.current?.focus();
    }
  }, [errors]);

  function updateCriterion(field: CriterionKey, value: ModelKey) {
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    setSubmitted(false);
    clearSaveError();
  }

  function toggleFlag(model: ModelKey) {
    setValues((current) => ({
      ...current,
      hallucinationFlags: current.hallucinationFlags.includes(model)
        ? current.hallucinationFlags.filter((flag) => flag !== model)
        : [...current.hallucinationFlags, model],
    }));
    setSubmitted(false);
    clearSaveError();
  }

  function validate(): FormErrors {
    const next: FormErrors = {};
    for (const criterion of CRITERIA) {
      if (!values[criterion.key]) {
        next[criterion.key] = 'Choose one answer.';
      }
    }
    if (values.comment.length > COMMENT_MAX_LENGTH) {
      next.comment = `Notes must be ${COMMENT_MAX_LENGTH} characters or fewer.`;
    }
    return next;
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();

    const nextErrors = validate();
    setErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      setSubmitted(false);
      return;
    }

    const evaluation: EvaluationRecord = {
      id: generateEvaluationId(),
      comparisonId: run.matchedComparisonId ?? `question-${run.runId}`,
      mostAccurate: values.mostAccurate as ModelKey,
      // The retired criteria are omitted rather than filled in with a guess.
      // An absent field reads as "not asked"; a fabricated one would read as a
      // student's answer.
      preferredModel: values.preferredModel as ModelKey,
      hallucinationFlags: values.hallucinationFlags,
      comment: values.comment.trim() || undefined,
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
      setSubmitted(true);
    } catch (error) {
      setSubmitted(false);
      if (error instanceof ApiError && error.code === EVALUATION_ALREADY_RECORDED_CODE) {
        // The backend already has this participant's rating of this run —
        // a second tab, or a retry after a slow save. Not an error to show.
        clearSaveError();
        setRefusedAsRated(true);
        markRated(courseId, run.runId, null);
      }
    }
  }

  if (submitted || alreadyRated) {
    const ratedEarlier = alreadyRated && !submitted;
    return (
      <div className="ui-stack ui-stack--loose">
        <PageHeader
          title="Evaluate Responses"
          description="Rate the responses to a course question."
        />
        <EmptyState
          size="full"
          illustration="model-ready"
          title={
            ratedEarlier
              ? 'You already rated this comparison'
              : preview
                ? 'Preview complete — nothing was saved'
                : 'Thanks — your ratings were recorded'
          }
          description={
            ratedEarlier
              ? 'Each comparison can be rated once. Ask another question on Compare to rate a new set of answers.'
              : preview
                ? "A student would see their thanks here. The backend checked this rating exactly as it would a student's, then discarded it."
                : 'Your feedback helps show which approach answers course questions best.'
          }
          action={
            <>
              {/* The rated run is left in place, not cleared: Compare and the
                  home page treat a rated run as finished, and the next question
                  replaces it. Clearing it here left Compare's settled answers
                  on screen with a link to a page that then had nothing to show. */}
              {newer && (
                <Button variant="primary" iconRight="forward" onClick={onOpenNewer}>
                  Rate your newer question
                </Button>
              )}
              <LinkButton
                to={studentCoursePath(courseId, 'compare')}
                variant={newer ? 'secondary' : 'primary'}
              >
                Compare another question
              </LinkButton>
              <LinkButton
                to={studentCoursePath(courseId, 'contribute')}
                variant="tertiary"
              >
                Contribute a question
              </LinkButton>
            </>
          }
        />
      </div>
    );
  }

  // An approach that could not answer cannot win a criterion. The same rule
  // the backend applies to a rating: an error, or no answer text at all.
  const unavailable = APPROACHES.filter((approach) => {
    const response = run.responses[approach.key];
    return Boolean(response?.error) || !response?.text?.trim();
  }).map((approach) => approach.key);

  const answeredCount = APPROACHES.length - unavailable.length;
  const firstErrorKey = CRITERIA.find((criterion) => errors[criterion.key])?.key;

  // With nothing to compare there is nothing to rate; offer the way out
  // rather than a form that cannot be completed.
  if (answeredCount === 0) {
    return (
      <div className="ui-stack ui-stack--loose">
        <PageHeader
          title="Evaluate Responses"
          description="Rate the responses to a course question."
        />
        <EmptyState
          size="full"
          illustration="contribute"
          title="No answers came through"
          description="None of the approaches could answer this question, so there is nothing to rate yet. Try asking again in a moment."
          action={
            newer ? (
              <Button variant="primary" iconRight="forward" onClick={onOpenNewer}>
                Rate your newer question
              </Button>
            ) : (
              <LinkButton
                to={studentCoursePath(courseId, 'compare')}
                variant="primary"
                iconRight="forward"
                onClick={() => clearRun(courseId)}
              >
                Ask again
              </LinkButton>
            )
          }
        />
      </div>
    );
  }

  return (
    <div className="ui-stack ui-stack--section">
      <PageHeader
        title="Evaluate Responses"
        description="Rate the four answers you just compared."
      />

      {answeredCount < APPROACHES.length && (
        <Callout tone="info" title="Some answers are unavailable">
          You can still rate the answers that did come through.
        </Callout>
      )}

      <ResponseStrip run={run} />

      <form className="evaluate__form" onSubmit={handleSubmit} noValidate>
        {preview && (
          <Callout
            tone="warning"
            title="Preview mode — responses are not saved"
            live={false}
          >
            Submitting sends this rating to the backend to be checked the way a
            student&apos;s would be. Nothing is stored, and no participant exists.
          </Callout>
        )}

        <div className="evaluate__criteria">
          {CRITERIA.map((criterion) => (
            <CriterionRow
              key={criterion.key}
              legend={criterion.legend}
              name={`${formId}-${criterion.key}`}
              value={values[criterion.key]}
              error={errors[criterion.key]}
              errorId={`${formId}-${criterion.key}-error`}
              disabled={saving}
              unavailable={unavailable}
              onChange={(value) => updateCriterion(criterion.key, value)}
              fieldsetRef={criterion.key === firstErrorKey ? firstErrorRef : undefined}
            />
          ))}
        </div>

        <fieldset className="evaluate__flags">
          <legend className="criterion__legend">
            Did any answer include information the syllabus does not support?
          </legend>
          <p className="criterion__hint">
            Leave these unchecked if nothing looked invented.
          </p>
          <div className="evaluate__flag-options">
            {APPROACHES.map((approach, index) => {
              const inputId = `${formId}-flag-${approach.key}`;
              return (
                <label
                  key={approach.key}
                  htmlFor={inputId}
                  className={`evaluate__flag${
                    values.hallucinationFlags.includes(approach.key)
                      ? ' evaluate__flag--selected'
                      : ''
                  }`}
                >
                  <input
                    type="checkbox"
                    id={inputId}
                    checked={values.hallucinationFlags.includes(approach.key)}
                    onChange={() => toggleFlag(approach.key)}
                    disabled={saving || unavailable.includes(approach.key)}
                  />
                  <span className="criterion__marker" aria-hidden="true">
                    {String.fromCharCode(65 + index)}
                  </span>
                  {approach.label}
                </label>
              );
            })}
          </div>
        </fieldset>

        <div className="evaluate__notes">
          <label className="ui-field__label" htmlFor={`${formId}-comment`}>
            Anything else? <span className="ui-field__requirement">(optional)</span>
          </label>
          <textarea
            id={`${formId}-comment`}
            className="evaluate__textarea"
            value={values.comment}
            onChange={(event) => {
              const comment = event.target.value;
              setValues((current) => ({ ...current, comment }));
              setErrors((current) => ({ ...current, comment: undefined }));
            }}
            rows={3}
            maxLength={COMMENT_MAX_LENGTH}
            disabled={saving}
            placeholder="What made one answer better than the others?"
          />
          <p className="ui-text-xs ui-text-muted">
            {values.comment.length} / {COMMENT_MAX_LENGTH}
          </p>
          {errors.comment && <p className="ui-field__error">{errors.comment}</p>}
        </div>

        <FormOutcome busy={saving}>
          {saveError && (
            <Callout tone="danger" title="Not saved">
              {
                toUserMessage(new Error(saveError), {
                  audience: 'student',
                  context: 'evaluation-save',
                }).message
              }
            </Callout>
          )}
        </FormOutcome>

        <div className="evaluate__submit">
          <Button type="submit" variant="primary" loading={saving} loadingLabel="Saving…">
            Submit evaluation
          </Button>
        </div>

        {/* Below the button, so arriving moves nothing the student is using. */}
        {newer && (
          <Callout
            tone="info"
            title="The answers to your newer question are ready"
            actions={
              <Button size="sm" variant="secondary" onClick={onOpenNewer} disabled={saving}>
                Skip to the newer question
              </Button>
            }
          >
            “{newer.question}” You can rate it after this one. If you skip now, this
            rating is not saved.
          </Callout>
        )}
      </form>
    </div>
  );
}
