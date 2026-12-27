import { useId, useState } from 'react';
import type { ApproachState, ApproachStates } from '../../context/comparisonRunner';
import type { PlaceInLine } from '../../lib/httpClient';
import { minutesText } from '../../lib/waitText';
import type { ModelKey } from '../../types';
import { APPROACHES, type ApproachCopy } from '../compare/approaches';
import { Icon } from '../ui/Icon';
import { Segmented } from '../ui/Segmented';

export interface AnswersProps {
  states: ApproachStates;
  /** Shown under each answer, e.g. the rating choices. */
  below?: (approach: ApproachCopy) => React.ReactNode;
  /** Answers from before: nothing is being waited for, so nothing counts them in. */
  finished?: boolean;
  /** Where in line the question is, while others are being answered first. */
  line?: PlaceInLine | null;
}

/** The place in line, in words. */
export function lineText({ ahead, waitSeconds }: PlaceInLine): string {
  const people = ahead === 1 ? '1 person is' : `${ahead} people are`;
  return ahead === 0
    ? `You're next. Your answers take ${minutesText(waitSeconds)}.`
    : `You're in line. ${people} ahead of you, so this takes ${minutesText(waitSeconds)}.`;
}

/** How many answers are in, and how many never came. */
function progress(ready: number, failed: number, total: number): string {
  if (ready === total) {
    return `All ${total} ready`;
  }
  if (failed === 0 || ready + failed < total) {
    return `${ready} of ${total} ready`;
  }
  return ready === 0 ? 'No answer came through' : `${ready} of ${total} ready, ${failed} did not work`;
}

/**
 * The four answers side by side, with how many are in.
 *
 * On a phone one is shown at a time and the names above switch between them.
 * All four stay in the page, so a rating choice made on one is never lost.
 */
export function Answers({ states, below, finished, line }: AnswersProps) {
  const [shown, setShown] = useState<ModelKey>('base');
  const count = (status: ApproachState['status']) =>
    APPROACHES.filter((approach) => states[approach.key].status === status).length;
  const ready = count('success');
  const total = APPROACHES.length;

  return (
    <section aria-label="Answers">
      {!finished && (
        <div className="ready">
          <span className="ready__bars" aria-hidden="true">
            {APPROACHES.map((approach, index) => (
              <span key={approach.key} data-on={index < ready} />
            ))}
          </span>
          <div role="status">
            <p>{line ? lineText(line) : progress(ready, count('error'), total)}</p>
            {line && (
              <p className="ready__line">Keep this page open. Your answers will appear here.</p>
            )}
          </div>
        </div>
      )}

      <Segmented
        className="seg--answers"
        label="Which answer to show"
        options={APPROACHES.map(({ key, label }) => ({ id: key, label }))}
        value={shown}
        onChange={setShown}
      />

      <div className="answers">
        {APPROACHES.map((approach) => (
          <Answer
            key={approach.key}
            approach={approach}
            state={states[approach.key]}
            shown={approach.key === shown}
          >
            {below?.(approach)}
          </Answer>
        ))}
      </div>
    </section>
  );
}

interface AnswerProps {
  approach: ApproachCopy;
  state: ApproachState;
  shown: boolean;
  children?: React.ReactNode;
}

function Answer({ approach, state, shown, children }: AnswerProps) {
  return (
    <article className="answer" data-shown={shown} aria-busy={state.status === 'loading'}>
      <header>
        <h2>{approach.label}</h2>
        <p className="answer__how">{approach.description}</p>
      </header>

      {state.status === 'loading' && (
        <div className="answer__waiting">
          {/* "Loading", not "Writing": a cached answer is not being written. */}
          <span className="ui-visually-hidden">Loading this answer</span>
          <i />
          <i />
          <i />
          <i />
        </div>
      )}
      {state.status === 'error' && <p className="answer__problem">{state.message}</p>}
      {state.status === 'success' && <p className="answer__text">{state.text}</p>}

      <div>
        {state.status === 'success' && <AnswerSource approach={approach} state={state} />}
      </div>
      {children}
    </article>
  );
}

function AnswerSource({
  approach,
  state,
}: {
  approach: ApproachCopy;
  state: Extract<ApproachState, { status: 'success' }>;
}) {
  const passages = state.passages ?? state.sources.map((label) => ({ label, text: '' }));
  const group = useId();
  const readsSyllabus = approach.key === 'rag' || approach.key === 'fineTunedRag';
  return (
    <details className="more">
      <summary>
        <Icon name="next" size={16} />
        Where this came from
      </summary>
      <div className="more__body">
        {passages.length > 0 && (
          <>
            <p>It read {passages.length === 1 ? 'this part' : 'these parts'} of the syllabus:</p>
            <ul className="passages">
              {passages.map((passage, index) => (
                <li key={index}>
                  <Passage {...passage} group={group} />
                </li>
              ))}
            </ul>
          </>
        )}
        {passages.length === 0 && (
          <p>
            {readsSyllabus
              ? 'Nothing in the syllabus matched this question.'
              : approach.key === 'base'
                ? 'Did not read the syllabus. This is general knowledge.'
                : 'Did not read the syllabus. This is what it remembers from training.'}
          </p>
        )}
        {/* Only staff testing asks for this. */}
        {state.model && <p>Answered by {state.model}</p>}
      </div>
    </details>
  );
}

/** One part of the syllabus: its heading, and the text on request, one part at a time. */
function Passage({ label, text, group }: { label: string; text: string; group: string }) {
  // The text often starts by repeating its heading.
  const body = (text.startsWith(label) ? text.slice(label.length) : text).trim();
  if (!body) {
    return <b>{label}</b>;
  }
  return (
    <details name={group}>
      <summary>
        <Icon name="next" size={14} />
        {label}
      </summary>
      {/* It can scroll, so the keyboard has to reach it. */}
      <p className="answer__passage" role="region" aria-label={label} tabIndex={0}>
        {body}
      </p>
    </details>
  );
}
