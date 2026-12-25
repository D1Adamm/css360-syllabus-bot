import { useCallback } from 'react';
import { APPROACHES } from '../../components/compare/approaches';
import { ApproachCard } from '../../components/compare/ApproachCard';
import { QuestionAsk } from '../../components/compare/QuestionAsk';
import { LinkButton } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { PageHeader } from '../../components/ui/PageHeader';
import { useCourseId } from '../../context/CourseContext';
import { useComparisonRunStore } from '../../context/ComparisonRunContext';
import { useComparisonRun } from '../../hooks/useComparisonRun';
import { useQuestionSuggestions } from '../../hooks/useQuestionSuggestions';
import { GENERATION_BUSY_MESSAGE } from '../../lib/errorMessages';
import { studentCoursePath } from '../../lib/roleRoutes';

/**
 * Ask one question, compare four answers.
 *
 * Everything on this page is scoped to the course id in the URL: the four model
 * requests, the suggested questions, and the stored run. `CourseRoute` keys on
 * that id, so switching courses remounts this page rather than carrying one
 * course's answers into another.
 *
 * The comparison is not this page's: it lives in `ComparisonRunProvider`, so
 * leaving for Contribute or Home while answers generate loses nothing, and
 * coming back shows the same question with whatever has arrived.
 */
export function ComparePage() {
  const courseId = useCourseId();
  const { getRun } = useComparisonRunStore();
  const suggestions = useQuestionSuggestions(courseId);
  const { states, activeQuestion, isRunning, run } = useComparisonRun(courseId);

  // A run stored earlier this session means Evaluate has something to show
  // even before a new question is asked — unless it has already been rated,
  // in which case there is nothing left to do with it.
  const storedRun = getRun(courseId);
  const unratedRun = storedRun && !storedRun.ratedAt ? storedRun : null;
  const ratedThisQuestion = Boolean(
    storedRun?.ratedAt && storedRun.question === activeQuestion,
  );
  const hasAnswered = Object.values(states).some((state) => state.status !== 'idle');

  const handleAsk = useCallback(
    (question: string) => {
      // Suggestions now come from this course's own examples, which have no
      // predefined-comparison id, so every run is recorded against its question
      // text. Results aggregation already falls back to that wording.
      run(question, null);
    },
    [run],
  );

  // The server turned at least one answer away as too busy to start. Prepared
  // questions answer without it, so offer those right where the refusal is.
  const busy = Object.values(states).some(
    (state) => state.status === 'error' && state.message === GENERATION_BUSY_MESSAGE,
  );
  const instantOffers = busy
    ? suggestions.instant.filter((question) => question !== activeQuestion)
    : [];

  const settled =
    hasAnswered &&
    !isRunning &&
    Object.values(states).every((state) => state.status !== 'loading');

  return (
    <div className="ui-stack ui-stack--section">
      <PageHeader
        title="Compare AI Responses"
        description="Ask one course question and compare how different AI approaches respond."
      />

      <QuestionAsk
        examples={suggestions.questions}
        examplesLabel={
          suggestions.source === 'course'
            ? 'Questions from this course'
            : 'Try an example'
        }
        examplesLoading={suggestions.loading}
        isRunning={isRunning}
        onAsk={handleAsk}
      />

      {!hasAnswered &&
        (unratedRun ? (
          /* A comparison from earlier this session is still waiting to be
             rated. Saying "no question asked yet" next to a link to it was a
             contradiction. */
          <EmptyState
            illustration="contribute"
            title="Ask another question"
            description={`You last asked “${unratedRun.question}”. Ask something new above, or go back and rate those answers.`}
            action={
              <LinkButton
                to={studentCoursePath(courseId, 'evaluate')}
                variant="secondary"
                iconRight="forward"
              >
                Rate your last comparison
              </LinkButton>
            }
          />
        ) : storedRun ? (
          <EmptyState
            illustration="contribute"
            title="Ask another question"
            description="You rated your last comparison. Type a new question above, or pick one of the suggestions, to compare again."
          />
        ) : (
          <EmptyState
            illustration="contribute"
            title="No question asked yet"
            description="Type a question above, or pick one of the suggestions, to see four different answers side by side."
          />
        ))}

      {hasAnswered && (
        <>
          <p className="compare__question" role="status" aria-label="Active question">
            <span className="compare__question-label">You asked</span>
            {activeQuestion}
          </p>

          <section className="compare__grid" aria-label="Responses">
            {APPROACHES.map((approach, index) => (
              <ApproachCard
                key={approach.key}
                label={approach.label}
                description={approach.description}
                marker={String.fromCharCode(65 + index)}
                state={states[approach.key]}
              />
            ))}
          </section>

          {instantOffers.length > 0 && (
            <div className="ask__examples" role="status">
              <span className="ask__examples-label">
                These questions answer right away while the site is busy:
              </span>
              <ul className="ask__chips" aria-label="Questions that answer right away">
                {instantOffers.map((question) => (
                  <li key={question}>
                    <button
                      type="button"
                      className="ask__chip"
                      onClick={() => handleAsk(question)}
                      disabled={isRunning}
                    >
                      {question}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Evaluation is offered only once every approach has finished, so a
              student never rates a half-loaded set. */}
          <div className="compare__actions">
            {settled && ratedThisQuestion ? (
              <p className="compare__actions-hint" role="status">
                You rated these answers. Ask another question to compare again.
              </p>
            ) : settled ? (
              <LinkButton
                to={studentCoursePath(courseId, 'evaluate')}
                variant="primary"
                iconRight="forward"
              >
                Evaluate these responses
              </LinkButton>
            ) : (
              <p className="compare__actions-hint" role="status">
                Waiting for all four responses…
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
