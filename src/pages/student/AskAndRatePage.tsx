import { useId, useRef, useState } from 'react';
import { Answers } from '../../components/ask/Answers';
import { AskBox } from '../../components/ask/AskBox';
import { QuestionHeading } from '../../components/ask/QuestionHeading';
import {
  RatingChoices,
  RatingEnd,
  unanswered,
  useRating,
} from '../../components/ask/RatingForm';
import { APPROACHES } from '../../components/compare/approaches';
import { Button } from '../../components/ui/Button';
import { useCourseId } from '../../context/CourseContext';
import { useComparisonRunStore } from '../../context/ComparisonRunContext';
import { useComparisonRun } from '../../hooks/useComparisonRun';
import { useQuestionSuggestions } from '../../hooks/useQuestionSuggestions';
import { closeQuestions } from '../../lib/closeQuestions';
import { GENERATION_BUSY_MESSAGE } from '../../lib/errorMessages';

/**
 * Ask one question, read four answers, rate them. All on one page.
 *
 * Everything here is scoped to the course in the URL; `CourseRoute` keys on it,
 * so switching courses starts afresh. The comparison itself lives in
 * `ComparisonRunProvider`, so leaving the page while answers load loses nothing.
 */
export function AskAndRatePage() {
  const courseId = useCourseId();
  const suggestions = useQuestionSuggestions(courseId);
  const { getRun } = useComparisonRunStore();
  const { states, activeQuestion, isRunning, line, run: ask } = useComparisonRun(courseId);

  // What is on screen, once every answer is in. Rating a half-loaded set would
  // compare answers with blanks, so until then there is nothing to rate.
  const stored = getRun(courseId);
  const finished = !isRunning && stored && stored.question === activeQuestion ? stored : null;

  const name = useId();
  const rating = useRating(courseId, finished);
  const noAnswer = finished ? unanswered(finished) : [];
  const nothingCame = noAnswer.length === APPROACHES.length;

  const inputRef = useRef<HTMLInputElement>(null);
  /** A question asked over an unfinished rating. It waits for a yes. */
  const [held, setHeld] = useState<string | null>(null);

  function askNow(question: string, options?: { instead?: boolean }) {
    setHeld(null);
    ask(question, null, options);
    window.scrollTo?.({ top: 0 });
  }

  function handleAsk(question: string): boolean {
    if (rating.saving) {
      return false;
    }
    if (rating.started) {
      setHeld(question);
      return false;
    }
    askNow(question);
    return true;
  }

  function focusBox() {
    inputRef.current?.focus({ preventScroll: true });
    window.scrollTo?.({ top: 0, behavior: 'smooth' });
  }

  // The server turned an answer away as too busy. Prepared questions answer
  // without it, so offer those right where the refusal is.
  const busy = Object.values(states).some(
    (state) => state.status === 'error' && state.message === GENERATION_BUSY_MESSAGE,
  );
  // The same goes for a place in line: the closest ready question first, so a
  // student can stop waiting if one of them is really what they meant.
  const ready = suggestions.instant.filter((question) => question !== activeQuestion);
  const close = line ? closeQuestions(activeQuestion, ready) : [];
  const instant = line || (busy && !isRunning) ? (close.length > 0 ? close : ready.slice(0, 3)) : [];

  return (
    <div>
      <QuestionHeading question={activeQuestion} />
      <AskBox
        asked={activeQuestion}
        suggestions={suggestions.questions}
        suggestionsLoading={suggestions.loading}
        ready={suggestions.instant}
        isRunning={isRunning}
        onAsk={handleAsk}
        inputRef={inputRef}
      />

      {held && (
        <div className="ask-held" role="alert">
          <p>
            <b>Your rating of these answers is not submitted yet.</b> If you ask “{held}” now, it
            will be lost.
          </p>
          <Button variant="primary" onClick={() => setHeld(null)}>
            Finish the rating
          </Button>
          <Button onClick={() => askNow(held)}>Ask anyway</Button>
        </div>
      )}

      {activeQuestion && (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            setHeld(null);
            void rating.submit();
          }}
        >
          <Answers
            states={states}
            line={line}
            below={(approach) => (
              <div
                className="fold"
                data-open={finished !== null && rating.done === null}
                inert={finished === null || rating.done !== null}
              >
                <div>
                  {finished && (
                    <RatingChoices
                      approach={approach}
                      rating={rating}
                      unavailable={noAnswer.includes(approach.key)}
                      name={name}
                    />
                  )}
                </div>
              </div>
            )}
          />

          {instant.length > 0 && (
            <div className="ask-instant" role="status">
              <p>
                {line
                  ? 'Don’t want to wait? These answer right away, and you leave the line:'
                  : 'These questions answer right away while the site is busy:'}
              </p>
              <ul className="suggestions" aria-label="Questions that answer right away">
                {instant.map((question) => (
                  <li key={question}>
                    <button
                      type="button"
                      className="suggestion"
                      onClick={() => (line ? askNow(question, { instead: true }) : handleAsk(question))}
                    >
                      {question}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="fold" data-open={finished !== null}>
            <div>
              {finished && nothingCame && (
                <div className="rating-end rating-end--done">
                  <div>
                    <h2>No answers came through</h2>
                    <p>There is nothing to rate yet. Try the same question again in a moment.</p>
                  </div>
                  <Button variant="primary" size="lg" onClick={() => askNow(finished.question)}>
                    Ask again
                  </Button>
                </div>
              )}
              {finished && !nothingCame && <RatingEnd rating={rating} onAskAnother={focusBox} />}
            </div>
          </div>
        </form>
      )}
    </div>
  );
}
