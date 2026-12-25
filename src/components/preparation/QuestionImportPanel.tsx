import { useId, useRef, useState } from 'react';
import { Callout } from '../ui/Callout';
import { SectionHeader } from '../ui/SectionHeader';
import { importSeedFile } from '../../lib/classroomPreparation';

export interface QuestionImportPanelProps {
  courseId: string;
  /** Called after a successful import, to reload the question list. */
  onImported: () => void;
}

type ImportState =
  | { status: 'idle' }
  | { status: 'working' }
  | { status: 'done'; message: string }
  | { status: 'error'; message: string };

/**
 * Upload a JSON file of question-and-answer pairs (for example a list made
 * with ChatGPT). They are added to the course as approved questions and
 * prepared for class automatically; the answers are kept only as training
 * data and are never shown on the Compare page.
 */
export function QuestionImportPanel({ courseId, onImported }: QuestionImportPanelProps) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<ImportState>({ status: 'idle' });

  async function handleFile(file: File | undefined) {
    if (!file) {
      return;
    }
    setState({ status: 'working' });
    try {
      const result = await importSeedFile(courseId, await file.text());
      const parts = [`${result.inserted} question${result.inserted === 1 ? '' : 's'} added`];
      if (result.skipped > 0) {
        parts.push(`${result.skipped} already in the course`);
      }
      if (result.failed > 0) {
        parts.push(`${result.failed} could not be saved`);
      }
      setState({ status: 'done', message: `${parts.join(', ')}. They will be prepared tonight.` });
      onImported();
    } catch (error) {
      setState({
        status: 'error',
        message: error instanceof Error ? error.message : 'The file could not be imported.',
      });
    } finally {
      if (input.current) {
        input.current.value = '';
      }
    }
  }

  return (
    <section className="ui-stack ui-stack--snug" aria-labelledby={`${inputId}-title`}>
      <SectionHeader
        title="Import questions"
        description='A JSON file listing {"question": …, "answer": …} pairs. Questions are added as approved and prepared automatically; answers are used only for training.'
        divider
        id={`${inputId}-title`}
      />
      <div>
        <input
          ref={input}
          id={inputId}
          type="file"
          accept=".json,application/json"
          aria-label="Choose a JSON file of questions to import"
          disabled={state.status === 'working'}
          onChange={(event) => void handleFile(event.target.files?.[0])}
        />
      </div>
      {state.status === 'working' && (
        <p className="ui-text-muted" role="status">
          Importing…
        </p>
      )}
      {state.status === 'done' && <Callout tone="success">{state.message}</Callout>}
      {state.status === 'error' && <Callout tone="danger">{state.message}</Callout>}
    </section>
  );
}
