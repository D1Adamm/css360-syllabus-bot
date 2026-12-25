import { useCallback, useMemo, useState } from 'react';
import { ContributeForm } from '../../components/contribute/ContributeForm';
import { Button } from '../../components/ui/Button';
import { Callout } from '../../components/ui/Callout';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { FormOutcome } from '../../components/ui/FormOutcome';
import { PageHeader } from '../../components/ui/PageHeader';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { useAdminPreview } from '../../context/AdminPreviewContext';
import { useSeedExamples } from '../../hooks/useSeedExamples';
import { toUserMessage } from '../../lib/errorMessages';
import type { SeedExample } from '../../types';

/**
 * Where students add example questions for their course.
 *
 * "Seed" never appears — it is our word for the record, not a thing a student
 * needs to know. Contributions are anonymous: no name is asked for and none is
 * stored.
 */
export function ContributePage() {
  const {
    seeds,
    loading,
    error,
    saving,
    addSeed,
    deleteSeed,
  } = useSeedExamples();
  // An administrator's preview: the form works as a student's does and the
  // submission goes nowhere, so the shell's "nothing is saved" banner stays
  // true on this page too. See AdminPreviewContext.
  const preview = useAdminPreview();

  const [addedThisVisit, setAddedThisVisit] = useState<SeedExample[]>([]);
  const [justAdded, setJustAdded] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<SeedExample | null>(null);
  // Kept here, not read from the hook: it reports one error for adding and for
  // every removal, and two of those can be under way at once.
  const [addError, setAddError] = useState<unknown>(null);
  const [notRemoved, setNotRemoved] = useState<readonly string[]>([]);

  // Only student-written examples appear here. AI-generated ones live in the
  // instructor's review queue.
  const contributions = useMemo(
    () => seeds.filter((seed) => seed.origin === 'user'),
    [seeds],
  );

  /*
   * What this student added.
   *
   * The backend marks the examples this anonymous participant contributed as
   * `mine` and sends no other student's unreviewed contribution at all, so the
   * list is theirs across reloads and days — not a per-tab memory. Examples
   * added on this visit are shown at once rather than after the next fetch.
   */
  const mine = useMemo(() => {
    const listed = contributions.filter((seed) => seed.mine);
    const listedIds = new Set(listed.map((seed) => seed.id));
    const fresh = addedThisVisit.filter((seed) => !listedIds.has(seed.id));
    return [...fresh, ...listed];
  }, [contributions, addedThisVisit]);

  // Older records may be missing a section; skip those rather than offering
  // an empty suggestion.
  const sections = useMemo(() => {
    const unique = new Set<string>();
    for (const seed of seeds) {
      const section = seed.sourceSection?.trim();
      if (section && section !== 'Not specified') {
        unique.add(section);
      }
    }
    return [...unique].sort((left, right) => left.localeCompare(right));
  }, [seeds]);

  const clearOutcome = useCallback(() => {
    setJustAdded(false);
    setAddError(null);
  }, []);

  const handleSubmit = useCallback(
    async (example: SeedExample) => {
      clearOutcome();
      if (preview) {
        setJustAdded(true);
        return;
      }
      try {
        await addSeed(example);
      } catch (caughtError) {
        setAddError(caughtError);
        throw caughtError;
      }
      setAddedThisVisit((current) => [{ ...example, mine: true }, ...current]);
      setJustAdded(true);
    },
    [addSeed, clearOutcome, preview],
  );

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete) {
      return;
    }
    const { id } = pendingDelete;
    setNotRemoved((current) => current.filter((other) => other !== id));
    setPendingDelete(null);
    try {
      await deleteSeed(id);
    } catch {
      setNotRemoved((current) => [...current, id]);
      return;
    }
    setAddedThisVisit((current) => current.filter((seed) => seed.id !== id));
  }, [deleteSeed, pendingDelete]);

  const addOutcome =
    addError !== null ? (
      <Callout tone="danger" title="Not saved">
        {toUserMessage(addError, {
          audience: 'student',
          context: 'example-save',
        }).message}
      </Callout>
    ) : !justAdded ? null : preview ? (
      <Callout tone="warning" title="Preview mode — contributions are not saved">
        A student&apos;s question would go to the instructor for review here.
        Nothing was submitted.
      </Callout>
    ) : (
      <Callout tone="success" title="Added — thanks">
        Your question was added. Your instructor may review or edit it before
        it is used. Your name is not attached to it.
      </Callout>
    );

  return (
    <div className="ui-stack ui-stack--section">
      <PageHeader
        title="Contribute a Question"
        description="Add a question and the answer you would expect. Your instructor reviews contributions before they are used to improve the course assistant. Your name is not attached to anything you add."
      />

      {error && (
        <Callout tone="danger" title="Couldn't load your questions">
          {toUserMessage(new Error(error), {
            audience: 'student',
            context: 'examples-load',
          }).message}
        </Callout>
      )}

      <ContributeForm
        existing={contributions}
        sections={sections}
        isSaving={saving}
        status={addOutcome}
        onSubmit={handleSubmit}
        onRefused={clearOutcome}
      />

      <section className="ui-stack">
        <SectionHeader
          title="Your questions"
          description="What you have added in this course. Everyone's contributions go to your instructor for review."
          divider
        />

        {loading ? (
          <p className="ui-text-muted" role="status" aria-live="polite">
            Loading…
          </p>
        ) : mine.length === 0 ? (
          <EmptyState
            illustration="contribute"
            title="Nothing added yet"
            description="A good question is something you genuinely had to look up in the syllabus."
          />
        ) : (
          <ul className="contribution-list" aria-label="Questions you added">
            {mine.map((seed) => (
              <li key={seed.id} className="contribution">
                <p className="contribution__question">{seed.instruction}</p>
                <p className="contribution__answer">{seed.response}</p>
                <div className="contribution__footer">
                  {seed.sourceSection && seed.sourceSection !== 'Not specified' && (
                    <span className="contribution__section">{seed.sourceSection}</span>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    iconLeft="delete"
                    onClick={() => setPendingDelete(seed)}
                  >
                    Remove
                  </Button>
                </div>
                {notRemoved.includes(seed.id) && (
                  <FormOutcome busy={false}>
                    <Callout tone="danger" title="Not removed">
                      This question is still in the course. Try again in a moment.
                    </Callout>
                  </FormOutcome>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <ConfirmDialog
        open={pendingDelete !== null}
        tone="danger"
        title="Remove this question?"
        description="It will be deleted from this course. This cannot be undone."
        confirmLabel="Remove"
        onConfirm={() => void confirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
