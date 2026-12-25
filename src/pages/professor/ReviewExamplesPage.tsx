import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ReviewListRow } from '../../components/review/ReviewListRow';
import { ReviewQueueCard } from '../../components/review/ReviewQueueCard';
import { editedAwaitingApprovalNotice } from '../../components/review/reviewLabels';
import { Button } from '../../components/ui/Button';
import { Callout } from '../../components/ui/Callout';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { ErrorState } from '../../components/ui/ErrorState';
import { EmptyState } from '../../components/ui/EmptyState';
import { Icon } from '../../components/ui/Icon';
import { PageHeader } from '../../components/ui/PageHeader';
import { useCourseId } from '../../context/CourseContext';
import { useCourseMetadata } from '../../hooks/useCourseMetadata';
import { useExampleReview, type ReviewDraft } from '../../hooks/useExampleReview';
import type { CourseSeedReviewRecord } from '../../lib/api';
import { toUserMessage } from '../../lib/errorMessages';
import {
  exampleAnswer,
  exampleQuestion,
  resolveExampleStatus,
} from '../../lib/exampleCounts';
import { findDuplicateExampleIds } from '../../lib/exampleDuplicates';
import {
  describeStarterGeneration,
  getStarterGeneration,
} from '../../lib/starterSeedGeneration';

type ReviewFilter = 'pending' | 'approved' | 'rejected' | 'edited' | 'all';
type ViewMode = 'list' | 'card';

const FILTERS: { id: ReviewFilter; label: string }[] = [
  { id: 'pending', label: 'Awaiting review' },
  { id: 'approved', label: 'Approved' },
  { id: 'edited', label: 'Edited' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'all', label: 'All' },
];

const ALL_CATEGORIES = 'All categories';

/** How long after the list moves a press is taken to be a leftover one. */
const SETTLE_MS = 1000;
/** The same for the keyboard, where only the highlight moves and pace matters. */
const KEY_SETTLE_MS = 500;

const DECISION_KEYS: Record<string, 'approved' | 'rejected' | undefined> = {
  a: 'approved',
  r: 'rejected',
};

const NOTHING_HELD: ReadonlySet<string> = new Set();

interface DecidedExamples {
  /** What was being looked at when these were decided. */
  scope: string;
  ids: ReadonlySet<string>;
}

function holdDecided(held: DecidedExamples, scope: string, seedId: string): DecidedExamples {
  return { scope, ids: new Set(held.scope === scope ? held.ids : []).add(seedId) };
}

/** Ticked examples, each with the status it had when it was ticked. */
type Ticks = ReadonlyMap<string, string>;

function withoutTicks(ticks: Ticks, gone: string[]): Ticks {
  return new Map([...ticks].filter(([id]) => !gone.includes(id)));
}

function matchesFilter(status: string, filter: ReviewFilter): boolean {
  if (filter === 'all') {
    return true;
  }
  if (filter === 'pending') {
    return status !== 'approved' && status !== 'rejected' && status !== 'edited';
  }
  return status === filter;
}

function isReviewed(status: string): boolean {
  return status === 'approved' || status === 'rejected' || status === 'edited';
}

function seedIdOf(example: CourseSeedReviewRecord): string {
  return String(example.id || '').trim();
}

function matchesSearch(example: CourseSeedReviewRecord, needle: string): boolean {
  if (!needle) {
    return true;
  }
  const haystack = [
    exampleQuestion(example),
    exampleAnswer(example),
    String(example.category || ''),
    String(example.sourceSection || ''),
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(needle);
}

/**
 * The review queue.
 *
 * Two modes for the same decision. Card view reads one example at a time and
 * is the right shape for a careful pass over a handful. List view exists
 * because a generated batch is fifty, and clicking Next fifty times is not
 * review, it is data entry — so the list puts every example, and every action
 * on it, on one scrollable page. Neither mode approves anything on its own:
 * generation and review stay separate, and every status change here is a
 * professor's explicit click.
 *
 * List view is the default for that reason. Card view is one click away and
 * unchanged.
 */
export interface ReviewExamplesPageProps {
  /**
   * Who is reviewing. The same page serves professors on their own courses
   * and administrators on any course (`/admin/courses/:courseId/review`); the
   * route says which. An administrator is told their decisions are audited,
   * because they are. Nothing else differs — one review workflow, not two.
   */
  audience?: 'professor' | 'admin';
}

export function ReviewExamplesPage({ audience = 'professor' }: ReviewExamplesPageProps = {}) {
  const courseId = useCourseId();
  const asAdmin = audience === 'admin';
  const {
    examples,
    counts,
    loading,
    error,
    busyId,
    bulkBusy,
    actionMessage,
    actionFailed,
    reload,
    approve,
    reject,
    saveEdit,
    reviewMany,
  } = useExampleReview(courseId);

  /*
   * Whether this course's starter examples are still being written.
   *
   * Read from the course's own metadata, which the generation job updates as
   * it goes. That is why a refresh keeps showing "generating": the answer is
   * durable and course-scoped, and this page only reads it.
   */
  const { metadata } = useCourseMetadata(courseId);
  const generation = getStarterGeneration(metadata);
  const generationMessage = describeStarterGeneration(generation.state);

  const fieldId = useId();
  const [view, setView] = useState<ViewMode>('list');
  const [filter, setFilter] = useState<ReviewFilter>('pending');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState(ALL_CATEGORIES);
  const [hideReviewed, setHideReviewed] = useState(false);
  const [index, setIndex] = useState(0);

  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [ticks, setTicks] = useState<Ticks>(new Map());
  /* The inline-edit draft, held here so it survives the row unmounting when an
     optimistic status change takes it out of the current filter. */
  const [edit, setEdit] = useState<
    { seedId: string; question: string; answer: string } | null
  >(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  /** True when the keyboard put the highlight where it is, so the row may scroll. */
  const [focusedByKeyboard, setFocusedByKeyboard] = useState(false);
  const [confirmingBulkReject, setConfirmingBulkReject] = useState(false);
  /*
   * A decision in the list shows on its own row. Announcing it above the list as
   * well pushed every row down by the height of the message, mid-review.
   */
  const [quietSuccess, setQuietSuccess] = useState(false);
  /** The row whose last save failed. It says so itself; the page top may be far away. */
  const [unsavedId, setUnsavedId] = useState<string | null>(null);

  const needle = search.trim().toLowerCase();

  /*
   * Decided examples keep their place.
   *
   * Taking a decided row out of the list slid the next one under the pointer
   * with its Approve button in the same spot, so a double click approved an
   * example nobody had read. A decided row now stays where it is, showing what
   * was decided, until the professor clears it or looks at something else:
   * `scope` names what is being looked at, and a decision only counts in its own.
   */
  const scope = JSON.stringify([courseId, view, filter, needle, category, hideReviewed]);
  const [decided, setDecided] = useState<DecidedExamples>({ scope, ids: NOTHING_HELD });
  if (decided.scope !== scope) {
    // Forgotten on the way out, so coming back does not bring them back.
    setDecided({ scope, ids: NOTHING_HELD });
  }
  const heldIds = decided.scope === scope ? decided.ids : NOTHING_HELD;
  const clearDecided = useCallback(() => setDecided({ scope, ids: NOTHING_HELD }), [scope]);

  /*
   * Set for a moment after another example takes the decided one's place, which
   * still happens in card view, after a bulk action and when an editor closes.
   * A second press inside it was meant for the example that has gone.
   */
  const [settling, setSettling] = useState(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const settle = useCallback((ms = SETTLE_MS) => {
    clearTimeout(settleTimer.current);
    setSettling(true);
    settleTimer.current = setTimeout(() => setSettling(false), ms);
  }, []);
  useEffect(() => () => clearTimeout(settleTimer.current), []);

  /*
   * The whole list moves when a message, a warning or the bulk bar above it
   * comes or goes, and then another row's Approve is under the pointer. Measured
   * rather than listed case by case, so nothing added above the list later can
   * bring the problem back.
   */
  const listRef = useRef<HTMLUListElement>(null);
  const listTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    const top = listRef.current
      ? Math.round(listRef.current.getBoundingClientRect().top + window.scrollY)
      : null;
    if (top !== null && listTop.current !== null && top !== listTop.current) {
      settle();
    }
    listTop.current = top;
  });

  const categories = useMemo(() => {
    const names = new Set<string>();
    for (const example of examples) {
      const name = String(example.category || '').trim();
      if (name) {
        names.add(name);
      }
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [examples]);

  /** Whether the filters show this example without it being held in place. */
  const belongsHere = useCallback(
    (example: CourseSeedReviewRecord) => {
      const status = resolveExampleStatus(example);
      return matchesFilter(status, filter) && !(hideReviewed && isReviewed(status));
    },
    [filter, hideReviewed],
  );

  const visible = useMemo(
    () =>
      examples.filter((example) => {
        if (heldIds.has(seedIdOf(example))) {
          return true;
        }
        if (!belongsHere(example)) {
          return false;
        }
        if (
          category !== ALL_CATEGORIES &&
          String(example.category || '').trim() !== category
        ) {
          return false;
        }
        return matchesSearch(example, needle);
      }),
    [examples, belongsHere, heldIds, category, needle],
  );

  const duplicateIds = useMemo(() => findDuplicateExampleIds(examples), [examples]);

  /*
   * A tick is for the example as it was. Once the example has been decided some
   * other way (its own button, card view, another tab) the tick no longer
   * counts, so a bulk action cannot undo a decision made since.
   */
  const selectedIds = useMemo(
    () =>
      new Set(
        examples
          .filter((example) => ticks.get(seedIdOf(example)) === resolveExampleStatus(example))
          .map(seedIdOf),
      ),
    [examples, ticks],
  );

  const reviewed = counts.approved + counts.rejected + counts.edited;
  const busy = busyId !== null || bulkBusy;

  // Approving the last item in a filter would otherwise leave the queue past
  // its end.
  useEffect(() => {
    setIndex((current) => Math.min(current, Math.max(0, visible.length - 1)));
  }, [visible.length]);

  useEffect(() => {
    setIndex(0);
  }, [filter]);

  /*
   * Keyboard focus survives the row it was on leaving the list.
   *
   * Approving under "Awaiting review" removes that row, and dropping focus
   * back to the top would undo the work of scrolling to it. Focus moves to
   * whatever now occupies the same position instead.
   */
  const focusedIndexRef = useRef(0);
  const focusedIndex = focusedId
    ? visible.findIndex((example) => seedIdOf(example) === focusedId)
    : -1;

  useEffect(() => {
    if (focusedIndex >= 0) {
      focusedIndexRef.current = focusedIndex;
      return;
    }
    if (view !== 'list' || visible.length === 0 || focusedId === null) {
      return;
    }
    const next = visible[Math.min(focusedIndexRef.current, visible.length - 1)];
    setFocusedId(next ? seedIdOf(next) : null);
  }, [focusedIndex, visible, focusedId, view]);

  const current = visible[index];

  const goPrevious = useCallback(() => {
    setIndex((value) => Math.max(0, value - 1));
  }, []);

  const goNext = useCallback(() => {
    setIndex((value) => Math.min(visible.length - 1, value + 1));
  }, [visible.length]);

  const moveFocus = useCallback(
    (delta: number) => {
      if (visible.length === 0) {
        return;
      }
      const from = focusedIndex >= 0 ? focusedIndex : -1;
      const next = Math.min(
        visible.length - 1,
        Math.max(0, from < 0 ? 0 : from + delta),
      );
      const example = visible[next];
      if (example) {
        setFocusedId(seedIdOf(example));
        setFocusedByKeyboard(true);
      }
    },
    [focusedIndex, visible],
  );

  const focusRowFromPointer = useCallback((seedId: string) => {
    setFocusedId(seedId);
    setFocusedByKeyboard(false);
  }, []);

  /** Decide one example. Its tick goes too, so no bulk action picks it up again. */
  const decide = useCallback(
    async (seedId: string, reviewStatus: 'approved' | 'rejected'): Promise<boolean> => {
      setQuietSuccess(view === 'list');
      setUnsavedId(null);
      if (view === 'list') {
        setDecided((held) => holdDecided(held, scope, seedId));
      } else {
        settle();
      }
      const saved = await (reviewStatus === 'approved' ? approve(seedId) : reject(seedId));
      if (saved) {
        setTicks((current) => withoutTicks(current, [seedId]));
      } else {
        // The message makes the row taller, which moves the rows below. In card
        // view the example comes back in place of the next one.
        settle();
        if (view === 'list') {
          setUnsavedId(seedId);
        }
      }
      return saved;
    },
    [approve, reject, scope, settle, view],
  );

  /** From the keyboard the highlight moves on by itself, to the next undecided row. */
  const decideFocused = useCallback(
    async (seedId: string, reviewStatus: 'approved' | 'rejected') => {
      const from = visible.findIndex((example) => seedIdOf(example) === seedId);
      const next = visible.find((example, at) => at > from && belongsHere(example));
      if ((await decide(seedId, reviewStatus)) && next) {
        settle(KEY_SETTLE_MS);
        setFocusedId((current) => (current === seedId ? seedIdOf(next) : current));
        setFocusedByKeyboard(true);
      }
    },
    [decide, belongsHere, settle, visible],
  );

  const startEdit = useCallback(
    (seedId: string) => {
      const example = examples.find((item) => seedIdOf(item) === seedId);
      if (!example) {
        return;
      }
      setExpandedIds((ids) => new Set(ids).add(seedId));
      setEdit({
        seedId,
        question: exampleQuestion(example),
        answer: exampleAnswer(example),
      });
    },
    [examples],
  );

  /*
   * Keyboard shortcuts.
   *
   * Ignored while typing, without exception: `a` inside the inline editor has
   * to be the letter a, not an approval. Every shortcut here duplicates a
   * button that is visible on the row, so nothing is reachable only this way.
   */
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || confirmingBulkReject) {
        return;
      }

      // A held-down key is one decision, not one for every example it reaches.
      const decision = event.repeat || settling ? null : DECISION_KEYS[event.key];

      if (view === 'card') {
        if (busy || !current) {
          return;
        }
        if (event.key === 'ArrowLeft' || event.key === 'k') {
          goPrevious();
        } else if (event.key === 'ArrowRight' || event.key === 'j') {
          goNext();
        } else if (decision) {
          void decide(seedIdOf(current), decision);
        }
        return;
      }

      if (event.key === 'ArrowDown' || event.key === 'j') {
        event.preventDefault();
        moveFocus(1);
        return;
      }
      if (event.key === 'ArrowUp' || event.key === 'k') {
        event.preventDefault();
        moveFocus(-1);
        return;
      }

      const focused = visible.find((example) => seedIdOf(example) === focusedId);
      if (!focused || busy) {
        return;
      }
      if (decision) {
        if (resolveExampleStatus(focused) !== decision) {
          void decideFocused(seedIdOf(focused), decision);
        }
      } else if (event.key === 'e') {
        startEdit(seedIdOf(focused));
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [
    busy,
    confirmingBulkReject,
    current,
    decide,
    decideFocused,
    focusedId,
    goNext,
    goPrevious,
    moveFocus,
    settling,
    startEdit,
    view,
    visible,
  ]);

  const handleSaveEdit = useCallback(
    (seedId: string, draft: ReviewDraft) => {
      setQuietSuccess(false);
      settle();
      void saveEdit(seedId, draft);
    },
    [saveEdit, settle],
  );

  const handleSaveAndApprove = useCallback(
    (seedId: string, draft: ReviewDraft) => {
      setQuietSuccess(false);
      settle();
      void saveEdit(seedId, draft, { approve: true });
    },
    [saveEdit, settle],
  );

  /*
   * Inline save closes the editor only once the write has landed. Closing it
   * optimistically would show the new wording next to an unchanged database.
   */
  const saveRowEdit = useCallback(
    async (seedId: string, draft: ReviewDraft, options?: { approve: boolean }) => {
      setQuietSuccess(false);
      setUnsavedId(null);
      setDecided((held) => holdDecided(held, scope, seedId));
      const saved = await saveEdit(seedId, draft, options);
      // The row changes height either way, which moves the rows below.
      settle();
      if (!saved) {
        setUnsavedId(seedId);
      } else {
        setEdit((current) => (current?.seedId === seedId ? null : current));
        setTicks((current) => withoutTicks(current, [seedId]));
      }
    },
    [saveEdit, scope, settle],
  );

  const toggleExpanded = useCallback((seedId: string) => {
    setExpandedIds((ids) => {
      const next = new Set(ids);
      if (next.has(seedId)) {
        next.delete(seedId);
      } else {
        next.add(seedId);
      }
      return next;
    });
  }, []);

  const toggleSelected = useCallback(
    (seedId: string) => {
      const example = examples.find((item) => seedIdOf(item) === seedId);
      if (!example) {
        return;
      }
      const status = resolveExampleStatus(example);
      // The bulk bar this brings up moves the list too, but nothing was decided,
      // so there is no second press to guard against.
      listTop.current = null;
      setTicks((current) =>
        current.get(seedId) === status
          ? withoutTicks(current, [seedId])
          : new Map(current).set(seedId, status),
      );
    },
    [examples],
  );

  const expandAll = useCallback(() => {
    setExpandedIds(new Set(visible.map(seedIdOf).filter(Boolean)));
  }, [visible]);

  const collapseAll = useCallback(() => {
    setExpandedIds(new Set());
  }, []);

  const selectAllVisible = useCallback(() => {
    // Not the decided ones still on screen: "reject selected" would undo them.
    setTicks(
      new Map(
        visible
          .filter((example) => belongsHere(example) && seedIdOf(example))
          .map((example) => [seedIdOf(example), resolveExampleStatus(example)]),
      ),
    );
  }, [belongsHere, visible]);

  const clearSelection = useCallback(() => {
    setTicks(new Map());
  }, []);

  /*
   * A bulk action covers the ticked examples on screen, and nothing else. A tick
   * hidden by a search or a filter is kept for when it is back on screen, and
   * the bar says it is being left out.
   */
  const selectedVisibleIds = visible.map(seedIdOf).filter((id) => selectedIds.has(id));
  const selectedCount = selectedVisibleIds.length;
  const hiddenSelectedCount = selectedIds.size - selectedCount;

  /*
   * Whatever failed stays selected, so a retry is one more click and the
   * professor can see exactly which examples did not go through.
   */
  async function runBulk(reviewStatus: 'approved' | 'rejected') {
    setQuietSuccess(false);
    setUnsavedId(null);
    const result = await reviewMany(selectedVisibleIds, reviewStatus);
    settle();
    setTicks((current) => withoutTicks(current, result.succeeded));
  }

  // Said on the row while that row is on screen, above the list otherwise.
  const failureOnRow =
    actionFailed &&
    view === 'list' &&
    unsavedId !== null &&
    visible.some((example) => seedIdOf(example) === unsavedId);

  const viewToggle = (
    <div className="review-view-toggle" role="group" aria-label="View mode">
      <button
        type="button"
        className={
          view === 'card' ? 'review-view-toggle__option is-active' : 'review-view-toggle__option'
        }
        aria-pressed={view === 'card'}
        onClick={() => setView('card')}
      >
        Card view
      </button>
      <button
        type="button"
        className={
          view === 'list' ? 'review-view-toggle__option is-active' : 'review-view-toggle__option'
        }
        aria-pressed={view === 'list'}
        onClick={() => setView('list')}
      >
        List view
      </button>
    </div>
  );

  return (
    <div className="ui-stack ui-stack--loose">
      <PageHeader
        title="Review Examples"
        eyebrow={asAdmin ? 'Admin' : undefined}
        description={
          asAdmin
            ? "Approve, edit, or reject this course's example questions on behalf of its instructors. Nothing is approved automatically, and every decision you make here is recorded in the audit trail."
            : 'Approve, edit, or reject the example questions collected for this course. Nothing is approved automatically.'
        }
        actions={
          <Button
            variant="tertiary"
            iconLeft="status"
            onClick={() => {
              clearDecided();
              void reload();
            }}
            disabled={loading || busy}
          >
            Refresh
          </Button>
        }
      />

      {/* When the load failed we know nothing about this course's examples.
          Showing the filter tabs with zeroes next to an error banner tells the
          reader two contradictory things, and the zeroes are the more
          believable one. So the error replaces the data entirely. */}
      {error ? (
        <ErrorState
          title="Examples unavailable"
          message={
            toUserMessage(new Error(error), {
              audience: 'professor',
              context: 'examples-load',
            }).message
          }
          onRetry={() => void reload()}
        />
      ) : (
        <>
          {actionMessage &&
            !failureOnRow &&
            (quietSuccess && !actionFailed ? (
              <p className="ui-visually-hidden" role="status">
                {actionMessage}
              </p>
            ) : (
              <Callout tone={actionFailed ? 'danger' : 'success'}>{actionMessage}</Callout>
            ))}

          {/* Examples have started arriving and more are still coming. A professor
              looking at six examples has no other way to know that. When there are
              none yet the empty state below says the same thing more prominently,
              so this would only repeat it.

              A failure is deliberately not announced here: once there are examples
              to review, telling a professor something went wrong on a page full of
              work they can do is alarming and useless. The empty state covers the
              case where it actually matters. */}
          {generation.state === 'generating' && counts.total > 0 && generationMessage && (
            <Callout tone="info" title={generationMessage.title}>
              {generationMessage.detail}
            </Callout>
          )}

          {/* Edited examples are reviewed but not decided. They used to sit
              under a calm "Edited" badge while the training export left them
              out, so a professor who edited twenty answers and never clicked
              Approve trained a model on none of them (audit finding B6). */}
          {!loading && counts.edited > 0 && (
            <Callout tone="warning" title={editedAwaitingApprovalNotice(counts.edited).title}>
              {editedAwaitingApprovalNotice(counts.edited).body}
            </Callout>
          )}

          <div className="review-controls">
            <div className="filter-tabs" role="tablist" aria-label="Filter examples">
              {FILTERS.map((item) => {
                const count =
                  item.id === 'pending'
                    ? counts.pending
                    : item.id === 'approved'
                      ? counts.approved
                      : item.id === 'edited'
                        ? counts.edited
                        : item.id === 'rejected'
                          ? counts.rejected
                          : counts.total;

                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={filter === item.id}
                    className={
                      filter === item.id
                        ? 'filter-tab filter-tab--active'
                        : 'filter-tab'
                    }
                    onClick={() => setFilter(item.id)}
                  >
                    {item.label}
                    <span className="filter-tab__count">{count}</span>
                  </button>
                );
              })}
            </div>

            {viewToggle}
          </div>

          {/* Two real numbers, not a progress bar. Nothing here knows how many
              examples a course "should" end up with, so a percentage would be
              invented. */}
          {counts.total > 0 && (
            <p className="review-progress" aria-live="polite">
              {reviewed} reviewed · {counts.pending} remaining
            </p>
          )}

          {loading ? (
            <p className="ui-text-muted" role="status" aria-live="polite">
              Loading examples…
            </p>
          ) : (
            <>
              {counts.total > 0 && (
                <div className="review-filters">
                  <div className="ui-field review-filters__search">
                    <label className="ui-field__label" htmlFor={`${fieldId}-search`}>
                      Search examples
                    </label>
                    <div className="ui-field__control">
                      <input
                        id={`${fieldId}-search`}
                        type="search"
                        value={search}
                        placeholder="Question or answer text…"
                        onChange={(event) => setSearch(event.target.value)}
                      />
                    </div>
                  </div>

                  {categories.length > 1 && (
                    <div className="ui-field">
                      <label className="ui-field__label" htmlFor={`${fieldId}-category`}>
                        Category
                      </label>
                      <div className="ui-field__control">
                        <select
                          id={`${fieldId}-category`}
                          value={category}
                          onChange={(event) => setCategory(event.target.value)}
                        >
                          <option value={ALL_CATEGORIES}>{ALL_CATEGORIES}</option>
                          {categories.map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}

                  <div className="review-filters__toggle">
                    <input
                      type="checkbox"
                      id={`${fieldId}-hide-reviewed`}
                      checked={hideReviewed}
                      onChange={(event) => setHideReviewed(event.target.checked)}
                    />
                    <label htmlFor={`${fieldId}-hide-reviewed`}>Hide reviewed</label>
                  </div>
                </div>
              )}

              {visible.length === 0 && counts.total === 0 && generationMessage ? (
                /* An empty course whose examples are still being made, or whose
                   generation failed, is not "nothing collected yet" — that wording
                   reads as "your upload did nothing" and is what left a professor
                   staring at zero with no explanation. */
                <EmptyState
                  illustration="empty-course"
                  title={generationMessage.title}
                  description={generationMessage.detail}
                />
              ) : visible.length === 0 ? (
                <EmptyState
                  illustration="empty-course"
                  title={
                    needle || category !== ALL_CATEGORIES
                      ? 'No matching examples'
                      : filter === 'pending'
                        ? 'Nothing waiting for you'
                        : 'Nothing to show'
                  }
                  description={
                    counts.total === 0
                      ? 'No example questions have been collected for this course yet.'
                      : needle || category !== ALL_CATEGORIES
                        ? 'Try a different search or category.'
                        : filter === 'pending'
                          ? 'Every example has been reviewed. Switch filters to revisit your decisions.'
                          : 'No examples match this filter.'
                  }
                />
              ) : view === 'card' ? (
                <>
                  <div className="review-queue-bar">
                    <p className="review-queue-bar__position" aria-live="polite">
                      {index + 1} of {visible.length}
                    </p>
                    <div className="review-queue-bar__controls">
                      <Button
                        variant="tertiary"
                        size="sm"
                        iconLeft="previous"
                        onClick={goPrevious}
                        disabled={index === 0 || busy}
                      >
                        Previous
                      </Button>
                      <Button
                        variant="tertiary"
                        size="sm"
                        iconRight="next"
                        onClick={goNext}
                        disabled={index >= visible.length - 1 || busy}
                      >
                        Next
                      </Button>
                    </div>
                  </div>

                  {current && (
                    <ReviewQueueCard
                      key={seedIdOf(current) || String(index)}
                      example={current}
                      busy={busyId === seedIdOf(current)}
                      // Until the save lands: if it fails, that example comes back.
                      locked={settling || busy}
                      onApprove={(seedId) => void decide(seedId, 'approved')}
                      onReject={(seedId) => void decide(seedId, 'rejected')}
                      onSaveEdit={handleSaveEdit}
                      onSaveAndApprove={handleSaveAndApprove}
                    />
                  )}

                  <p className="review-shortcuts">
                    <Icon name="info" size={13} />
                    <span>
                      <kbd>←</kbd> <kbd>→</kbd> to move · <kbd>a</kbd> approve ·{' '}
                      <kbd>r</kbd> reject
                    </span>
                  </p>
                </>
              ) : (
                <>
                  <div className="review-list-bar">
                    <p className="review-list-bar__count" aria-live="polite">
                      Showing {visible.length} of {counts.total}
                    </p>
                    <div className="review-list-bar__controls">
                      {/* Always there, so that a first decision moves nothing. */}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={clearDecided}
                        disabled={!visible.some((example) => !belongsHere(example))}
                      >
                        Clear decided
                      </Button>
                      <Button size="sm" variant="ghost" onClick={expandAll}>
                        Expand all
                      </Button>
                      <Button size="sm" variant="ghost" onClick={collapseAll}>
                        Collapse all
                      </Button>
                      <Button size="sm" variant="ghost" onClick={selectAllVisible}>
                        Select all visible
                      </Button>
                    </div>
                  </div>

                  {selectedCount > 0 && (
                    <div className="review-bulk-bar" role="region" aria-label="Bulk actions">
                      <p className="review-bulk-bar__count" aria-live="polite">
                        {selectedCount} selected
                        {hiddenSelectedCount > 0 &&
                          ` · ${hiddenSelectedCount} more ticked but not shown here, left alone`}
                      </p>
                      <div className="review-bulk-bar__actions">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void runBulk('approved')}
                          loading={bulkBusy}
                          loadingLabel="Saving…"
                          disabled={busyId !== null}
                        >
                          Approve selected
                        </Button>
                        <Button
                          size="sm"
                          variant="tertiary"
                          onClick={() => setConfirmingBulkReject(true)}
                          disabled={busy}
                        >
                          Reject selected
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={clearSelection}
                          disabled={bulkBusy}
                        >
                          Clear selection
                        </Button>
                      </div>
                    </div>
                  )}

                  <ul ref={listRef} className="review-list" aria-label="Examples awaiting your decision">
                    {visible.map((example, position) => {
                      const seedId = seedIdOf(example);
                      return (
                        <ReviewListRow
                          key={seedId || String(position)}
                          example={example}
                          position={position + 1}
                          total={visible.length}
                          expanded={expandedIds.has(seedId)}
                          selected={selectedIds.has(seedId)}
                          draft={
                            edit?.seedId === seedId
                              ? { question: edit.question, answer: edit.answer }
                              : null
                          }
                          focused={focusedId === seedId}
                          revealWhenFocused={focusedByKeyboard}
                          busy={busyId === seedId}
                          disabled={
                            bulkBusy || settling || (busyId !== null && busyId !== seedId)
                          }
                          duplicate={duplicateIds.has(seedId)}
                          problem={failureOnRow && unsavedId === seedId ? actionMessage : null}
                          onToggleExpanded={toggleExpanded}
                          onToggleSelected={toggleSelected}
                          onFocusRow={focusRowFromPointer}
                          onStartEdit={startEdit}
                          onDraftChange={(patch) =>
                            setEdit((current) =>
                              current?.seedId === seedId
                                ? { ...current, ...patch }
                                : current,
                            )
                          }
                          onCancelEdit={() => setEdit(null)}
                          onSaveEdit={(id, draft) => void saveRowEdit(id, draft)}
                          onSaveAndApprove={(id, draft) =>
                            void saveRowEdit(id, draft, { approve: true })
                          }
                          onApprove={(id) => void decide(id, 'approved')}
                          onReject={(id) => void decide(id, 'rejected')}
                        />
                      );
                    })}
                  </ul>

                  <p className="review-shortcuts">
                    <Icon name="info" size={13} />
                    <span>
                      <kbd>↑</kbd> <kbd>↓</kbd> to move · <kbd>a</kbd> approve ·{' '}
                      <kbd>r</kbd> reject · <kbd>e</kbd> edit
                    </span>
                  </p>
                </>
              )}
            </>
          )}
        </>
      )}

      <ConfirmDialog
        open={confirmingBulkReject}
        tone="danger"
        title={`Reject ${selectedCount} ${selectedCount === 1 ? 'example' : 'examples'}?`}
        description="Rejected examples are excluded from training. You can approve them again later from the Rejected filter."
        confirmLabel="Reject selected"
        onConfirm={() => {
          setConfirmingBulkReject(false);
          void runBulk('rejected');
        }}
        onCancel={() => setConfirmingBulkReject(false)}
      />
    </div>
  );
}
