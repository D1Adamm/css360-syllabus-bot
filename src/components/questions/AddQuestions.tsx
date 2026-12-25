import { useId, useState } from 'react';
import { importSeedFile } from '../../lib/classroomPreparation';
import { createSeed } from '../../lib/dbApi';
import { importFileText } from '../../lib/questionImport';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { FormOutcome } from '../ui/FormOutcome';
import { Icon } from '../ui/Icon';
import { usePopup } from '../ui/usePopup';

export interface AddQuestionsProps {
  courseId: string;
  /** Something was added: read the list again. */
  onAdded: (message: string) => void;
}

/** The Add menu, and the windows it opens. */
export function AddQuestions({ courseId, onAdded }: AddQuestionsProps) {
  const { open, setOpen, rootRef, buttonRef } = usePopup();
  const [window, setWindow] = useState<'write' | 'import' | null>(null);

  function show(which: 'write' | 'import') {
    // The window gives focus back to the button, not to a menu that is closed.
    buttonRef.current?.focus();
    setOpen(false);
    setWindow(which);
  }

  return (
    <div ref={rootRef} className="popup-root">
      <button
        ref={buttonRef}
        type="button"
        className="ui-button ui-button--secondary ui-button--md"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="add" size={18} />
        Add
      </button>
      <div className="popup popup--right" data-open={open} inert={!open}>
        <button type="button" onClick={() => show('write')}>
          Write a question
        </button>
        <button type="button" onClick={() => show('import')}>
          Import questions
        </button>
      </div>
      {window === 'write' && (
        <WriteQuestion courseId={courseId} onAdded={onAdded} onClose={() => setWindow(null)} />
      )}
      {window === 'import' && (
        <ImportQuestions courseId={courseId} onAdded={onAdded} onClose={() => setWindow(null)} />
      )}
    </div>
  );
}

interface WindowProps extends AddQuestionsProps {
  onClose: () => void;
}

function problemText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function WriteQuestion({ courseId, onAdded, onClose }: WindowProps) {
  const id = useId();
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setProblem(null);
    try {
      // The person writing it is the person who would approve it.
      await createSeed(courseId, {
        instruction: question.trim(),
        response: answer.trim(),
        origin: 'prototype',
        status: 'approved',
        reviewStatus: 'approved',
      });
      onAdded('Your question was added to Approved.');
      onClose();
    } catch (error) {
      setProblem(problemText(error, 'Your question was not saved. Try again in a moment.'));
      setSaving(false);
    }
  }

  return (
    <Dialog title="Write a question" onClose={onClose}>
      <form
        className="window-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label htmlFor={`${id}-q`}>Question</label>
        <textarea
          id={`${id}-q`}
          rows={2}
          value={question}
          disabled={saving}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <label htmlFor={`${id}-a`}>Answer</label>
        <textarea
          id={`${id}-a`}
          rows={4}
          value={answer}
          disabled={saving}
          onChange={(event) => setAnswer(event.target.value)}
        />
        <FormOutcome busy={saving}>
          {problem && (
            <p className="question__problem" role="alert">
              {problem}
            </p>
          )}
        </FormOutcome>
        <div className="ui-dialog__actions">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!question.trim() || !answer.trim()}
            loading={saving}
            loadingLabel="Adding…"
          >
            Add question
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ImportQuestions({ courseId, onAdded, onClose }: WindowProps) {
  const id = useId();
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function add() {
    if (!file) {
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      const result = await importSeedFile(courseId, importFileText(file.name, await file.text()));
      const parts = [`${result.inserted} question${result.inserted === 1 ? '' : 's'} added to Approved`];
      if (result.skipped > 0) {
        parts.push(`${result.skipped} already in the course`);
      }
      if (result.failed > 0) {
        parts.push(`${result.failed} could not be saved`);
      }
      onAdded(`${parts.join(', ')}.`);
      onClose();
    } catch (error) {
      setProblem(problemText(error, 'The file could not be read.'));
      setSaving(false);
    }
  }

  return (
    <Dialog title="Import questions" onClose={onClose}>
      <form
        className="window-form"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <p>
          Choose a spreadsheet saved as CSV, with a column named Question and a column named Answer. A
          JSON file works too.
        </p>
        <p>The questions are added as approved. Ones the course already has are skipped.</p>
        <label className="ui-visually-hidden" htmlFor={`${id}-file`}>
          File of questions
        </label>
        <input
          id={`${id}-file`}
          type="file"
          accept=".csv,.tsv,.json,text/csv,application/json"
          disabled={saving}
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            setProblem(null);
          }}
        />
        <FormOutcome busy={saving}>
          {problem && (
            <p className="question__problem" role="alert">
              {problem}
            </p>
          )}
        </FormOutcome>
        <div className="ui-dialog__actions">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!file}
            loading={saving}
            loadingLabel="Adding…"
          >
            Add these questions
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
