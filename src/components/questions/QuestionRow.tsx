import { memo, useEffect, useId, useRef } from 'react';
import type { ReviewDraft } from '../../hooks/useExampleReview';
import type { CourseQuestion } from '../../lib/questionList';
import { Button } from '../ui/Button';
import { FormOutcome } from '../ui/FormOutcome';
import { Icon } from '../ui/Icon';
import { usePopup } from '../ui/usePopup';

export type Decision = 'approved' | 'rejected';

/** What a row can ask the page to do. One object, so an unchanged row is not drawn again. */
export interface QuestionActions {
  decide: (id: string, decision: Decision) => void;
  undo: (id: string) => void;
  select: (id: string) => void;
  focus: (id: string) => void;
  startEdit: (id: string) => void;
  changeDraft: (patch: Partial<ReviewDraft>) => void;
  cancelEdit: () => void;
  save: (approve: boolean) => void;
  remove: (id: string) => void;
}

export interface QuestionRowProps {
  item: CourseQuestion;
  actions: QuestionActions;
  selected: boolean;
  /** The live wording while this question is being edited, otherwise null. */
  draft: ReviewDraft | null;
  /** The row the keys act on. */
  focused: boolean;
  /** Scroll to it when it becomes the focused one: only when the keys moved there. */
  reveal: boolean;
  saving: boolean;
  duplicate: boolean;
  /** Decided just now, and still here until it is cleared. */
  decided: boolean;
  /** Why the last save of this question failed, or null. */
  problem: string | null;
}

export const QuestionRow = memo(function QuestionRow({
  item,
  actions,
  selected,
  draft,
  focused,
  reveal,
  saving,
  duplicate,
  decided,
  problem,
}: QuestionRowProps) {
  const rowRef = useRef<HTMLLIElement>(null);

  /*
   * The keys move a highlight, so the highlighted row comes into view by itself.
   * A press must never do this: it focuses the row before the button is let go,
   * and scrolling in between slides the control out from under the pointer.
   */
  useEffect(() => {
    if (focused && reveal && typeof rowRef.current?.scrollIntoView === 'function') {
      rowRef.current.scrollIntoView({ block: 'nearest' });
    }
  }, [focused, reveal]);

  const name = `question ${item.number}`;

  return (
    <li
      ref={rowRef}
      className="question"
      data-focused={focused}
      data-decided={decided}
      aria-label={`Question ${item.number}`}
      onFocusCapture={() => actions.focus(item.id)}
    >
      <input
        type="checkbox"
        aria-label={`Select ${name}`}
        checked={selected}
        disabled={decided}
        onChange={() => actions.select(item.id)}
      />

      <div className="question__body">
        {draft ? (
          <EditForm item={item} draft={draft} saving={saving} actions={actions} />
        ) : (
          <>
            <h2>
              <span className="question__number">{item.number}</span> {item.question}
            </h2>
            <p className="question__answer">{item.answer}</p>
          </>
        )}

        {(item.quote || item.section) && (
          <p className="question__syllabus">
            <b>Syllabus{item.section ? `, ${item.section}` : ''}.</b>{' '}
            {item.quote && <mark>{item.quote}</mark>}
          </p>
        )}

        <Notes item={item} duplicate={duplicate} />

        {item.original && !draft && (
          <details className="more">
            <summary>
              <Icon name="next" size={16} />
              What this said before you edited it
            </summary>
            <div className="more__body">
              <p>
                <b>{item.original.question}</b>
              </p>
              <p>{item.original.answer}</p>
            </div>
          </details>
        )}

        {problem && (
          <FormOutcome busy={saving}>
            <p className="question__problem" role="alert">
              Not saved. {problem}
            </p>
          </FormOutcome>
        )}
      </div>

      {!draft && (
        <div className="question__actions">
          {decided ? (
            <>
              <strong>{item.tab === 'review' ? 'Back in To review' : stateWord(item)}</strong>
              <Button
                onClick={() => actions.undo(item.id)}
                disabled={saving}
                aria-label={`Undo ${name}`}
              >
                Undo
              </Button>
            </>
          ) : (
            <>
              {item.tab !== 'approved' && (
                <Button
                  variant="primary"
                  onClick={() => actions.decide(item.id, 'approved')}
                  disabled={saving}
                  aria-label={`Approve ${name}`}
                >
                  Approve
                </Button>
              )}
              <Button
                onClick={() => actions.startEdit(item.id)}
                disabled={saving}
                aria-label={`Edit ${name}`}
              >
                Edit
              </Button>
              {item.tab !== 'rejected' && (
                <Button
                  variant="ghost"
                  onClick={() => actions.decide(item.id, 'rejected')}
                  disabled={saving}
                  aria-label={`Reject ${name}`}
                >
                  Reject
                </Button>
              )}
              {item.deletable && <RowMenu name={name} onDelete={() => actions.remove(item.id)} />}
            </>
          )}
        </div>
      )}
    </li>
  );
});

function stateWord(item: CourseQuestion): string {
  return item.tab === 'approved' ? 'Approved' : 'Rejected';
}

function Notes({ item, duplicate }: { item: CourseQuestion; duplicate: boolean }) {
  const notes = [
    item.edited && 'Edited',
    item.fromStudent && 'Added by a student',
    duplicate && 'Possible duplicate',
    item.note && `Your note: ${item.note}`,
  ].filter(Boolean);
  if (notes.length === 0 && item.unsupported.length === 0) {
    return null;
  }
  return (
    <ul className="question__notes" aria-label="Notes">
      {item.unsupported.map((claim) => (
        <li key={claim} className="is-warning">
          The syllabus does not say this: {claim}
        </li>
      ))}
      {notes.map((note) => (
        <li key={String(note)}>{note}</li>
      ))}
    </ul>
  );
}

function EditForm({
  item,
  draft,
  saving,
  actions,
}: {
  item: CourseQuestion;
  draft: ReviewDraft;
  saving: boolean;
  actions: QuestionActions;
}) {
  const id = useId();
  const firstRef = useRef<HTMLTextAreaElement>(null);
  const empty = !draft.question.trim() || !draft.answer.trim();
  // Saving an approved question keeps it approved. The other choice would take
  // it away from students without saying so.
  const approved = item.tab === 'approved';

  useEffect(() => {
    firstRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="question__edit" role="group" aria-label={`Edit question ${item.number}`}>
      <label htmlFor={`${id}-q`}>Question</label>
      <textarea
        ref={firstRef}
        id={`${id}-q`}
        rows={1}
        value={draft.question}
        disabled={saving}
        onChange={(event) => actions.changeDraft({ question: event.target.value })}
      />
      <label htmlFor={`${id}-a`}>Answer</label>
      <textarea
        id={`${id}-a`}
        rows={2}
        value={draft.answer}
        disabled={saving}
        onChange={(event) => actions.changeDraft({ answer: event.target.value })}
      />
      <label htmlFor={`${id}-n`}>Note to yourself (optional)</label>
      <textarea
        id={`${id}-n`}
        rows={1}
        value={draft.reviewNotes ?? ''}
        disabled={saving}
        onChange={(event) => actions.changeDraft({ reviewNotes: event.target.value })}
      />
      <div className="question__edit-actions">
        <Button
          variant="primary"
          onClick={() => actions.save(true)}
          disabled={empty}
          loading={saving}
          loadingLabel="Saving…"
        >
          {approved ? 'Save' : 'Save and approve'}
        </Button>
        {!approved && (
          <Button onClick={() => actions.save(false)} disabled={empty || saving}>
            Save changes
          </Button>
        )}
        <Button variant="ghost" onClick={actions.cancelEdit} disabled={saving}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function RowMenu({ name, onDelete }: { name: string; onDelete: () => void }) {
  const { open, setOpen, rootRef, buttonRef } = usePopup();
  return (
    <div ref={rootRef} className="popup-root">
      <button
        ref={buttonRef}
        type="button"
        className="icon-button"
        aria-label={`More for ${name}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="more" size={20} />
      </button>
      <div className="popup popup--right" data-open={open} inert={!open}>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            onDelete();
          }}
        >
          Delete
        </button>
      </div>
    </div>
  );
}
