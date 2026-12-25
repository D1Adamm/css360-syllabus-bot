import { useId, useRef, useState } from 'react';
import { Button } from '../ui/Button';
import { FormField } from '../ui/FormField';
import { FormOutcome } from '../ui/FormOutcome';
import type { SeedExample } from '../../types';
import {
  generateUserSeedId,
  isDuplicateQuestion,
  isMeaningfulText,
} from '../../utils/seedDataUtils';

export interface ContributeFormProps {
  /** The questions the course already has, to catch one that is there. */
  existing: SeedExample[];
  /** The headings of the syllabus, offered while typing. */
  sections: string[];
  isSaving: boolean;
  /** The outcome of the last submission, shown beside the button. */
  status?: React.ReactNode;
  onSubmit: (example: SeedExample) => Promise<void>;
  /** Something typed was not valid, so nothing was sent. */
  onRefused: () => void;
}

interface Values {
  question: string;
  answer: string;
  section: string;
}

const INITIAL: Values = { question: '', answer: '', section: '' };

type Errors = Partial<Record<keyof Values, string>>;

/**
 * A question, the answer to expect, and where the syllabus says it. The fields
 * a student has no opinion about are saved with their usual values. No name is
 * asked for.
 */
export function ContributeForm({
  existing,
  sections,
  isSaving,
  status,
  onSubmit,
  onRefused,
}: ContributeFormProps) {
  const formId = useId();
  const [values, setValues] = useState<Values>(INITIAL);
  const [errors, setErrors] = useState<Errors>({});
  const submitRef = useRef<HTMLButtonElement>(null);
  const questionRef = useRef<HTMLTextAreaElement>(null);
  const answerRef = useRef<HTMLTextAreaElement>(null);

  function update<K extends keyof Values>(field: K, value: Values[K]) {
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  }

  function validate(): Errors {
    const next: Errors = {};
    const question = values.question.trim();
    const answer = values.answer.trim();

    if (!question) {
      next.question = 'Type your question.';
    } else if (question.length < 10) {
      next.question = 'Write a little more, at least 10 characters.';
    } else if (question.length > 300) {
      next.question = 'Keep the question under 300 characters.';
    } else if (!isMeaningfulText(question)) {
      next.question = 'Write a question in words.';
    } else if (isDuplicateQuestion(question, existing)) {
      next.question = 'This question is already in the course.';
    }

    if (!answer) {
      next.answer = 'Type the answer you would expect.';
    } else if (answer.length < 20) {
      next.answer = 'Write a little more, at least 20 characters.';
    } else if (answer.length > 1200) {
      next.answer = 'Keep the answer under 1200 characters.';
    } else if (!isMeaningfulText(answer)) {
      next.answer = 'Write the answer in words.';
    }

    return next;
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();

    const nextErrors = validate();
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      onRefused();
      // The errors are far above the button on a phone.
      (nextErrors.question ? questionRef : answerRef).current?.focus();
      return;
    }

    // The stored shape is unchanged; the fields a student no longer sets get
    // neutral defaults so existing readers and exports keep working.
    const example: SeedExample = {
      id: generateUserSeedId(),
      instruction: values.question.trim(),
      response: values.answer.trim(),
      category: 'General',
      sourceSection: values.section.trim() || 'Not specified',
      difficulty: 'Medium',
      directlyAnswered: true,
      origin: 'user',
      createdAt: new Date().toISOString(),
    };

    try {
      await onSubmit(example);
    } catch {
      // The page shows why through `status`; what was typed stays to retry.
      return;
    }
    setValues(INITIAL);
    setErrors({});
    // Stay at the button, where the outcome is. Moving to the first field
    // scrolled the outcome off a phone's screen.
    submitRef.current?.focus({ preventScroll: true });
  }

  return (
    <form className="form" onSubmit={handleSubmit} noValidate>
      <FormField label="Your question" error={errors.question} required>
        {({ id, describedBy, invalid }) => (
          <textarea
            ref={questionRef}
            id={id}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            value={values.question}
            onChange={(event) => update('question', event.target.value)}
            rows={2}
            maxLength={300}
            disabled={isSaving}
          />
        )}
      </FormField>

      <FormField
        label="The answer you would expect"
        hint="What the syllabus says, in your own words."
        error={errors.answer}
        required
      >
        {({ id, describedBy, invalid }) => (
          <textarea
            ref={answerRef}
            id={id}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            value={values.answer}
            onChange={(event) => update('answer', event.target.value)}
            rows={5}
            maxLength={1200}
            disabled={isSaving}
          />
        )}
      </FormField>

      <FormField
        label="Where in the syllabus is this?"
        hint="Pick a part of the syllabus, or type it."
        optional
      >
        {({ id, describedBy }) => (
          <input
            id={id}
            aria-describedby={describedBy}
            list={`${formId}-sections`}
            value={values.section}
            onChange={(event) => update('section', event.target.value)}
            disabled={isSaving}
            maxLength={120}
          />
        )}
      </FormField>

      <datalist id={`${formId}-sections`}>
        {sections.map((section) => (
          <option key={section} value={section} />
        ))}
      </datalist>

      <div className="card__actions">
        <Button
          ref={submitRef}
          type="submit"
          variant="primary"
          size="lg"
          loading={isSaving}
          loadingLabel="Adding…"
        >
          Add question
        </Button>
      </div>
      <FormOutcome busy={isSaving}>{status}</FormOutcome>
    </form>
  );
}
