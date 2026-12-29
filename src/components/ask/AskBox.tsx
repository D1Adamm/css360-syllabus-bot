import { useId, useRef, useState } from 'react';
import { closeQuestions } from '../../lib/closeQuestions';
import { Button } from '../ui/Button';

/**
 * The longest question the backend's generation routes accept
 * (`schemas.QUESTION_MAX_LENGTH`), which is also the longest question a
 * rating may record. Enforced here so a student is never handed four answers
 * to a question they then cannot rate.
 */
export const QUESTION_MAX_LENGTH = 2000;

const SHOWN_AT_FIRST = 3;
const NONE: string[] = [];

export interface AskBoxProps {
  /** The question on screen, or empty before the first one. */
  asked: string;
  /** Suggested questions. May be empty. */
  suggestions: string[];
  suggestionsLoading?: boolean;
  /** Questions that answer right away. The ones close to what is typed come first. */
  ready?: string[];
  isRunning: boolean;
  /** Return false to refuse for now; what was typed then stays in the box. */
  onAsk: (question: string) => boolean | void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}

/**
 * The question box, and a few questions to press instead of typing.
 *
 * Asking empties the box: the question itself moves up to be the page's
 * heading, and the box is ready for the next one.
 */
export function AskBox({
  asked,
  suggestions,
  suggestionsLoading = false,
  ready = NONE,
  isRunning,
  onAsk,
  inputRef,
}: AskBoxProps) {
  const inputId = useId();
  const ownRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? ownRef;
  const [value, setValue] = useState('');
  const [showAll, setShowAll] = useState(false);

  // Typed almost the same as one that is already answered: put it in reach.
  const close = closeQuestions(value, ready, SHOWN_AT_FIRST);
  const others = [...new Set([...close, ...suggestions])].filter((question) => question !== asked);
  const visible = showAll ? others : others.slice(0, SHOWN_AT_FIRST);
  const more = others.length - visible.length;

  function ask(question: string) {
    const trimmed = question.trim();
    if (!trimmed || isRunning) {
      return;
    }
    if (onAsk(trimmed) !== false) {
      setValue('');
    }
  }

  return (
    <section aria-label="Ask a question">
      <form
        className="askbox"
        onSubmit={(event) => {
          event.preventDefault();
          ask(value);
        }}
      >
        <label className="ui-visually-hidden" htmlFor={inputId}>
          Your question about this course
        </label>
        <input
          ref={ref}
          id={inputId}
          type="text"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={asked ? 'Ask something else' : 'Type a question'}
          autoComplete="off"
          enterKeyHint="send"
          maxLength={QUESTION_MAX_LENGTH}
        />
        <Button
          type="submit"
          variant="primary"
          disabled={value.trim() === ''}
          loading={isRunning}
          loadingLabel="Asking…"
        >
          Ask
        </Button>
      </form>

      {/* Holds the row's height, so the page does not jump when they arrive. */}
      {suggestionsLoading && <div className="suggestions suggestions--loading" aria-hidden="true" data-loading />}

      {!suggestionsLoading && others.length > 0 && (
        <ul className="suggestions" aria-label="Suggested questions">
          {visible.map((question) => (
            <li key={question}>
              <button
                type="button"
                className="suggestion"
                disabled={isRunning}
                onClick={() => ask(question)}
              >
                {question}
              </button>
            </li>
          ))}
          {others.length > SHOWN_AT_FIRST && (
            <li>
              <button type="button" className="suggestion" onClick={() => setShowAll(!showAll)}>
                {showAll ? 'Show fewer' : `${more} more`}
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
