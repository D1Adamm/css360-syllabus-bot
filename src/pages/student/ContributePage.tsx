import { useCallback, useEffect, useMemo, useState } from 'react';
import { ContributeForm } from '../../components/contribute/ContributeForm';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { ErrorState } from '../../components/ui/ErrorState';
import { Icon } from '../../components/ui/Icon';
import { useAdminPreview } from '../../context/AdminPreviewContext';
import { useCourseId } from '../../context/CourseContext';
import { useSeedExamples } from '../../hooks/useSeedExamples';
import { fetchSyllabusSections } from '../../lib/api';
import { toUserMessage } from '../../lib/errorMessages';
import type { SeedExample } from '../../types';

/** What became of a question, in a student's words. Only one nobody has looked at can be taken back. */
function decisionOn(question: SeedExample): { text: string; open: boolean } {
  switch (question.reviewStatus ?? question.status) {
    case 'approved':
      return { text: 'Approved by your instructor', open: false };
    case 'rejected':
      return { text: 'Not used by your instructor', open: false };
    case 'edited':
      return { text: 'Your instructor is working on it', open: false };
    default:
      return { text: 'Waiting for your instructor', open: true };
  }
}

/** Where students add questions for their course. No name is asked for and none is saved. */
export function ContributePage() {
  const courseId = useCourseId();
  const { seeds, loading, error, retry, saving, addSeed, deleteSeed } = useSeedExamples();
  // Somebody only looking at the student pages: the form works, and nothing is sent.
  const preview = useAdminPreview();

  const [sections, setSections] = useState<string[]>([]);
  const [added, setAdded] = useState<SeedExample[]>([]);
  const [justAdded, setJustAdded] = useState(false);
  const [removing, setRemoving] = useState<SeedExample | null>(null);
  // Kept apart for each question: two removals can be under way at once.
  const [addError, setAddError] = useState<unknown>(null);
  const [notRemoved, setNotRemoved] = useState<Record<string, string>>({});

  useEffect(() => {
    let left = false;
    setSections([]);
    // Only suggestions: without them the field is typed in.
    fetchSyllabusSections(courseId).then((list) => !left && setSections(list), () => undefined);
    return () => {
      left = true;
    };
  }, [courseId]);

  // The backend marks what this student added. What was added just now is not in that list yet.
  const mine = useMemo(() => {
    const listed = seeds.filter((seed) => seed.mine);
    const ids = new Set(listed.map((seed) => seed.id));
    return [...added.filter((seed) => !ids.has(seed.id)), ...listed];
  }, [seeds, added]);

  const clearOutcome = useCallback(() => {
    setJustAdded(false);
    setAddError(null);
  }, []);

  async function add(question: SeedExample) {
    clearOutcome();
    if (!preview) {
      try {
        await addSeed(question);
      } catch (caught) {
        setAddError(caught);
        throw caught;
      }
      setAdded((current) => [{ ...question, mine: true }, ...current]);
    }
    setJustAdded(true);
  }

  async function remove() {
    if (!removing) {
      return;
    }
    const { id } = removing;
    setNotRemoved(({ [id]: _, ...rest }) => rest);
    setRemoving(null);
    try {
      await deleteSeed(id);
      setAdded((current) => current.filter((seed) => seed.id !== id));
    } catch (caught) {
      const decided = (caught as { status?: number }).status === 409;
      setNotRemoved((current) => ({
        ...current,
        [id]: decided
          ? 'Your instructor has already looked at this question, so it stays.'
          : 'This question was not removed. Try again in a moment.',
      }));
    }
  }

  const outcome =
    addError !== null ? (
      <p className="problem" role="alert">
        {toUserMessage(addError, { audience: 'student', context: 'example-save' }).message}
      </p>
    ) : justAdded ? (
      <p className="good" role="status">
        <Icon name="success" size={20} />
        {preview ? 'This is where a student is thanked. Nothing was saved.' : 'Thanks, your question is added.'}
      </p>
    ) : null;

  return (
    <div className="page-narrow">
      <h1 className="ui-page-header__title">Add a question you had to look up</h1>
      <p className="lead">Your instructor checks it before it is used. Your name is not saved with it.</p>

      <ContributeForm
        existing={[...added, ...seeds]}
        sections={sections}
        isSaving={saving}
        status={outcome}
        onSubmit={add}
        onRefused={clearOutcome}
      />

      {error ? (
        <div className="part-title">
          <ErrorState
            title="Your questions could not be loaded"
            message="They are still saved, and you can add another one."
            onRetry={retry}
          />
        </div>
      ) : (
        !loading &&
        mine.length > 0 && (
          <>
            <h2 className="part-title">Your questions</h2>
            <ul className="comments" aria-label="Your questions">
              {mine.map((question) => {
                const decision = decisionOn(question);
                return (
                  <li key={question.id}>
                    <b>{question.instruction}</b>
                    <p>{question.response}</p>
                    <div className="comments__end">
                      <span className="rows__end">{decision.text}</span>
                      {decision.open && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setRemoving(question)}
                          aria-label={`Remove: ${question.instruction}`}
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                    {notRemoved[question.id] && (
                      <p className="problem" role="alert">
                        {notRemoved[question.id]}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )
      )}

      <ConfirmDialog
        open={removing !== null}
        tone="danger"
        title="Remove this question?"
        description="It is deleted from the course. This cannot be undone."
        confirmLabel="Remove"
        onConfirm={() => void remove()}
        onCancel={() => setRemoving(null)}
      />
    </div>
  );
}
