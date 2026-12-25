import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AddQuestions } from '../../components/questions/AddQuestions';
import { QuestionRow, type Decision, type QuestionActions } from '../../components/questions/QuestionRow';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { ErrorState } from '../../components/ui/ErrorState';
import { Icon } from '../../components/ui/Icon';
import { animate } from '../../components/ui/motion';
import { Segmented } from '../../components/ui/Segmented';
import { usePopup } from '../../components/ui/usePopup';
import { useCourseId } from '../../context/CourseContext';
import { useCourseMetadata } from '../../hooks/useCourseMetadata';
import { useExampleReview, type ReviewDraft } from '../../hooks/useExampleReview';
import type { SeedReviewStatus } from '../../lib/api';
import { formatCourseCode } from '../../lib/courseLabels';
import { toUserMessage } from '../../lib/errorMessages';
import { findDuplicateExampleIds } from '../../lib/exampleDuplicates';
import {
  matchesSearch,
  numbersIn,
  QUESTION_TABS,
  questionsAsText,
  tabOf,
  toCourseQuestions,
  type CourseQuestion,
  type QuestionTab,
} from '../../lib/questionList';
import { deleteSeedExample } from '../../lib/seedExamplesDb';
import { describeStarterGeneration, getStarterGeneration } from '../../lib/starterSeedGeneration';
import { downloadFile } from '../../utils/exportData';

/** How long after the list moves a press is taken to be a leftover one. */
const SETTLE_MS = 1000;
/** Approve or Reject turns into Undo where it stands; the second half of a double click is not an undo. */
const UNDO_GUARD_MS = 600;
/** The list is read again this often while the page is open, faster while questions are being written. */
const REFRESH_MS = 60_000;
const REFRESH_WHILE_WRITING_MS = 10_000;

const KEYS: Record<string, Decision | undefined> = { a: 'approved', r: 'rejected' };

/** Questions decided since the tab was opened, each with the state it had before. */
type Decided = ReadonlyMap<string, SeedReviewStatus>;

const NONE: ReadonlyMap<string, never> = new Map<string, never>();

function without<Value>(map: ReadonlyMap<string, Value>, ids: string[]): ReadonlyMap<string, Value> {
  return new Map([...map].filter(([id]) => !ids.includes(id)));
}

/**
 * Every question of a course, and the decision about each.
 *
 * Questions are read in bulk, often fifty at a time, so everything needed to
 * decide is on the row and nothing has to be opened. A decided question stays
 * where it is, with Undo, until it is cleared: taking it out would slide the
 * next one under the pointer, and a double click would then approve a question
 * nobody had read.
 *
 * The same page serves a course's professors and administrators. The backend
 * records which of them decided.
 */
export function QuestionsPage() {
  const courseId = useCourseId();
  const {
    examples,
    counts,
    loading,
    error,
    busyIds,
    bulkBusy,
    actionMessage,
    actionFailed,
    reload,
    refresh,
    approve,
    reject,
    undo,
    saveEdit,
    reviewMany,
  } = useExampleReview(courseId);
  const { metadata } = useCourseMetadata(courseId);
  const generation = getStarterGeneration(metadata);
  const writing = generation.state === 'generating';

  const [tab, setTab] = useState<QuestionTab>('review');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [decided, setDecided] = useState<Decided>(NONE);
  /** Ticked questions, each with the state it had then. Decided some other way, the tick is void. */
  const [ticks, setTicks] = useState<ReadonlyMap<string, SeedReviewStatus>>(NONE);
  const [edit, setEdit] = useState<{ id: string; draft: ReviewDraft } | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [focusedByKey, setFocusedByKey] = useState(false);
  const [unsaved, setUnsaved] = useState<ReadonlyMap<string, string>>(NONE);
  const [removing, setRemoving] = useState<CourseQuestion | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [removal, setRemoval] = useState<{ busy: boolean; problem: string | null }>({
    busy: false,
    problem: null,
  });
  /** What just happened, said in the line above the list. */
  const [said, setSaid] = useState('');

  const all = useMemo(() => toCourseQuestions(examples), [examples]);
  const byId = useMemo(() => new Map(all.map((item) => [item.id, item])), [all]);
  const duplicates = useMemo(() => findDuplicateExampleIds(examples), [examples]);
  const categories = useMemo(
    () => [...new Set(all.map((item) => item.category).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [all],
  );
  const counted: Record<QuestionTab, number> = {
    review: counts.pending + counts.edited,
    approved: counts.approved,
    rejected: counts.rejected,
    all: counts.total,
  };

  const visible = useMemo(
    () =>
      all.filter(
        (item) =>
          (tab === 'all' || item.tab === tab || decided.has(item.id)) &&
          (!category || item.category === category) &&
          matchesSearch(item, search),
      ),
    [all, tab, decided, category, search],
  );

  /*
   * Whatever moves the list while someone is pressing buttons in it (a message
   * above it, questions arriving) puts another question's Approve under the
   * pointer. Measured, not listed case by case, so nothing added later can
   * bring that back.
   */
  const listRef = useRef<HTMLUListElement>(null);
  const listTop = useRef<number | null>(null);
  const settledAt = useRef(0);
  useLayoutEffect(() => {
    const top = listRef.current
      ? Math.round(listRef.current.getBoundingClientRect().top + window.scrollY)
      : null;
    if (top !== null && listTop.current !== null && top !== listTop.current) {
      settledAt.current = Date.now() + SETTLE_MS;
    }
    listTop.current = top;
  });

  // The list keeps itself up to date.
  useEffect(() => {
    const timer = setInterval(
      () => document.visibilityState !== 'hidden' && void refresh(),
      writing ? REFRESH_WHILE_WRITING_MS : REFRESH_MS,
    );
    return () => clearInterval(timer);
  }, [refresh, writing]);

  const decidedAt = useRef(new Map<string, number>());

  const remember = useCallback((item: CourseQuestion) => {
    decidedAt.current.set(item.id, Date.now());
    setDecided((current) =>
      current.has(item.id) ? current : new Map(current).set(item.id, item.status),
    );
  }, []);

  const failed = useCallback((id: string) => {
    setUnsaved((current) => new Map(current).set(id, ''));
    setDecided((current) => without(current, [id]));
  }, []);

  const decide = useCallback(
    async (id: string, decision: Decision): Promise<boolean> => {
      const item = byId.get(id);
      if (!item || Date.now() < settledAt.current) {
        return false;
      }
      setSaid('');
      setUnsaved((current) => without(current, [id]));
      remember(item);
      setTicks((current) => without(current, [id]));
      const saved = await (decision === 'approved' ? approve(id) : reject(id));
      if (!saved) {
        failed(id);
      }
      return saved;
    },
    [approve, byId, failed, reject, remember],
  );

  const undoOne = useCallback(
    async (id: string) => {
      const before = decided.get(id);
      if (!before || Date.now() - (decidedAt.current.get(id) ?? 0) < UNDO_GUARD_MS) {
        return;
      }
      setUnsaved((current) => without(current, [id]));
      if (await undo(id, before)) {
        setDecided((current) => without(current, [id]));
      } else {
        setUnsaved((current) => new Map(current).set(id, ''));
      }
    },
    [decided, undo],
  );

  const startEdit = useCallback(
    (id: string) => {
      const item = byId.get(id);
      if (item) {
        setEdit({
          id,
          draft: { question: item.question, answer: item.answer, reviewNotes: item.note },
        });
      }
    },
    [byId],
  );

  /* The editor closes only once the save has landed, so a failed one keeps the words. */
  const save = useCallback(
    async (approveToo: boolean) => {
      const item = edit && byId.get(edit.id);
      if (!edit || !item) {
        return;
      }
      setSaid('');
      setUnsaved((current) => without(current, [item.id]));
      const saved = await saveEdit(
        item.id,
        {
          question: edit.draft.question.trim(),
          answer: edit.draft.answer.trim(),
          reviewNotes: edit.draft.reviewNotes?.trim(),
        },
        { approve: approveToo },
      );
      if (!saved) {
        setUnsaved((current) => new Map(current).set(item.id, ''));
        return;
      }
      if (tab !== 'all' && tabOf(approveToo ? 'approved' : 'edited') !== item.tab) {
        remember({ ...item, status: item.status === 'generated' ? 'edited' : item.status });
      }
      setEdit((current) => (current?.id === item.id ? null : current));
      setTicks((current) => without(current, [item.id]));
      // Back to the row, not to the top of the page: the field that had focus is gone.
      requestAnimationFrame(() =>
        listRef.current
          ?.querySelector<HTMLElement>(`[aria-label="Question ${item.number}"] input`)
          ?.focus({ preventScroll: true }),
      );
    },
    [byId, edit, remember, saveEdit, tab],
  );

  // The newest version of each, behind functions that never change: a row is
  // drawn again only when its own question does.
  const latest = useRef({ decide, undoOne, startEdit, save, byId });
  useLayoutEffect(() => {
    latest.current = { decide, undoOne, startEdit, save, byId };
  });
  const actions = useMemo<QuestionActions>(
    () => ({
      decide: (id, decision) => void latest.current.decide(id, decision),
      undo: (id) => void latest.current.undoOne(id),
      startEdit: (id) => latest.current.startEdit(id),
      save: (approveToo) => void latest.current.save(approveToo),
      select: (id) => {
        const status = latest.current.byId.get(id)?.status;
        if (status) {
          setTicks((current) =>
            current.get(id) === status ? without(current, [id]) : new Map(current).set(id, status),
          );
        }
      },
      focus: (id) => {
        setFocusedId(id);
        setFocusedByKey(false);
      },
      changeDraft: (patch) =>
        setEdit((current) => current && { ...current, draft: { ...current.draft, ...patch } }),
      cancelEdit: () => setEdit(null),
      remove: (id) => {
        setRemoval({ busy: false, problem: null });
        setRemoving(latest.current.byId.get(id) ?? null);
      },
    }),
    [],
  );

  const tickable = visible.filter((item) => !decided.has(item.id));
  const ticked = tickable.filter((item) => ticks.get(item.id) === item.status);

  // Ticked, then searched or filtered away. Nobody can see them, so nothing is done to them.
  const hidden = all.filter(
    (item) => ticks.get(item.id) === item.status && !decided.has(item.id) && !ticked.includes(item),
  ).length;

  async function decideMany(items: CourseQuestion[], decision: Decision) {
    setSaid('');
    const result = await reviewMany(
      items.map((item) => item.id),
      decision,
    );
    for (const item of items) {
      if (result.succeeded.includes(item.id)) {
        remember(item);
      }
    }
    // Whatever failed stays ticked, so trying again is one press.
    setTicks((current) => without(current, result.succeeded));
  }

  /*
   * The keys. Each one repeats a button on the row, and none works while
   * someone is typing.
   */
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target instanceof Element ? event.target : null;
      const typing =
        target?.closest('textarea, select, [contenteditable="true"], [role="dialog"], [role="alertdialog"]') ||
        (target instanceof HTMLInputElement && target.type !== 'checkbox');
      if (typing || event.metaKey || event.ctrlKey || event.altKey || removing || rejecting) {
        return;
      }
      const at = visible.findIndex((item) => item.id === focusedId);
      const go = (item: CourseQuestion | undefined) => {
        if (item) {
          setFocusedId(item.id);
          setFocusedByKey(true);
        }
      };
      if (event.key === 'ArrowDown' || event.key === 'j') {
        event.preventDefault();
        go(visible[Math.min(visible.length - 1, at + 1)]);
        return;
      }
      if (event.key === 'ArrowUp' || event.key === 'k') {
        event.preventDefault();
        go(visible[Math.max(0, at - 1)]);
        return;
      }
      const item = visible[at];
      // A key held down is one decision, not one for every question it reaches.
      if (!item || event.repeat || decided.has(item.id) || busyIds.has(item.id)) {
        return;
      }
      const decision = KEYS[event.key];
      if (decision && item.tab !== decision && edit?.id !== item.id) {
        go(visible.slice(at + 1).find((next) => !decided.has(next.id)));
        void decide(item.id, decision);
      } else if (event.key === 'e') {
        event.preventDefault();
        startEdit(item.id);
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [busyIds, decide, decided, edit, focusedId, rejecting, removing, startEdit, visible]);

  function openTab(next: QuestionTab) {
    if (next === tab) {
      return;
    }
    const order = QUESTION_TABS.map(({ id }) => id);
    const from = order.indexOf(next) > order.indexOf(tab) ? 36 : -36;
    setTab(next);
    setDecided(NONE);
    setTicks(NONE);
    setSaid('');
    listTop.current = null;
    requestAnimationFrame(() =>
      animate(listRef.current, [
        { opacity: 0, transform: `translateX(${from}px)` },
        { opacity: 1, transform: 'none' },
      ]),
    );
  }

  function download() {
    const items = all.filter((item) => tab === 'all' || item.tab === tab);
    const course = [formatCourseCode(metadata?.name), metadata?.title].filter(Boolean).join(', ');
    const label = QUESTION_TABS.find(({ id }) => id === tab)!.label;
    downloadFile(
      questionsAsText(items, { course: course || courseId, tab }),
      `${formatCourseCode(metadata?.name) || courseId} questions, ${label.toLowerCase()}.txt`,
      'text/plain;charset=utf-8',
    );
    setSaid(`Downloaded ${items.length} question${items.length === 1 ? '' : 's'}.`);
  }

  async function remove() {
    if (!removing) {
      return;
    }
    setRemoval({ busy: true, problem: null });
    try {
      await deleteSeedExample(courseId, removing.id);
      setRemoving(null);
      setSaid('The question was deleted.');
      await refresh();
    } catch (caught) {
      setRemoval({
        busy: false,
        problem: toUserMessage(caught, { audience: 'professor', context: 'example-review' }).message,
      });
    }
  }

  if (error) {
    return (
      <div className="ui-stack">
        <h1 className="ui-page-header__title">Questions</h1>
        <ErrorState
          title="The questions could not be loaded"
          message={
            toUserMessage(new Error(error), { audience: 'professor', context: 'examples-load' }).message
          }
          onRetry={() => void reload()}
        />
      </div>
    );
  }

  const waiting = counted.review;
  const heading = loading
    ? 'Questions'
    : counts.total === 0
      ? writing
        ? 'Questions are being written'
        : 'No questions yet'
      : waiting === 0
        ? 'Every question is checked'
        : `${waiting} question${waiting === 1 ? '' : 's'} to check`;
  const generationMessage = describeStarterGeneration(generation.state);
  const bulkMessage = !loading && actionMessage && actionFailed && unsaved.size === 0 ? actionMessage : '';
  const line =
    said || bulkMessage || (decided.size > 0 ? 'Decided ones stay here until cleared.' : '');

  return (
    <div>
      <h1 className="ui-page-header__title">{heading}</h1>
      {(writing || counts.total === 0) && generationMessage && (
        <p className="lead">{generationMessage.detail}</p>
      )}
      {!loading && counts.total === 0 && !generationMessage && (
        <p className="lead">
          Questions are written from the syllabus after you upload it. You can also add your own.
        </p>
      )}

      <div className="toolbar">
        <Segmented
          label="Which questions to show"
          options={QUESTION_TABS.map(({ id, label }) => ({
            id,
            label,
            count: loading ? undefined : counted[id],
          }))}
          value={tab}
          onChange={openTab}
        />
        <div className="toolbar__tools">
        <input
          type="search"
          className="search"
          aria-label="Search questions, or type question numbers"
          placeholder="Search or number"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            listTop.current = null;
          }}
        />
        {categories.length > 1 && (
          <CategoryFilter categories={categories} value={category} onChange={setCategory} />
        )}
        <Button
          iconLeft="download"
          onClick={download}
          disabled={loading || counted[tab] === 0}
          title={
            tab === 'all'
              ? 'Saves every question of the course as a text file'
              : 'Saves the questions of this tab as a text file'
          }
        >
          Download
        </Button>
        <AddQuestions
          courseId={courseId}
          onAdded={(message) => {
            setSaid(message);
            void refresh();
          }}
        />
        </div>
      </div>

      {loading ? (
        <p className="list-line" role="status">
          Loading the questions…
        </p>
      ) : (
        counts.total > 0 && (
          <>
            <div className="list-line">
              <label className="select-all">
                <input
                  type="checkbox"
                  checked={tickable.length > 0 && ticked.length === tickable.length}
                  disabled={tickable.length === 0 || bulkBusy}
                  onChange={(event) =>
                    setTicks(
                      event.target.checked
                        ? new Map(tickable.map((item) => [item.id, item.status]))
                        : NONE,
                    )
                  }
                />
                Select all {tickable.length}
              </label>
              <p role="status" data-problem={line !== '' && line === bulkMessage}>
                {line}
              </p>
              <Button
                variant="ghost"
                disabled={decided.size === 0}
                onClick={() => {
                  setDecided(NONE);
                  setSaid('');
                }}
              >
                Clear decided
              </Button>
            </div>

            {visible.length === 0 ? (
              <NothingShown
                all={all}
                tab={tab}
                search={search}
                filtered={search.trim() !== '' || category !== ''}
                onOpenTab={openTab}
                onClear={() => {
                  setSearch('');
                  setCategory('');
                }}
              />
            ) : (
              <ul ref={listRef} className="questions" aria-label="Questions">
                {visible.map((item, index) => {
                  const pair = tab === 'review' ? sameFact(visible, index) : null;
                  return [
                    pair && (
                      <li key={`fact-${item.id}`} className="questions__pair">
                        <p>
                          The next {pair.length} are about the same thing
                          {item.section ? `, ${item.section}` : ''}.
                        </p>
                        {pair.every((one) => decided.has(one.id)) ? (
                          <strong>Decided</strong>
                        ) : (
                          <Button
                            disabled={bulkBusy}
                            onClick={() =>
                              void decideMany(
                                pair.filter((one) => !decided.has(one.id)),
                                'approved',
                              )
                            }
                          >
                            Approve {pair.length === 2 ? 'both' : `all ${pair.length}`}
                          </Button>
                        )}
                      </li>
                    ),
                    <QuestionRow
                      key={item.id}
                      item={item}
                      actions={actions}
                      selected={ticks.get(item.id) === item.status && !decided.has(item.id)}
                      draft={edit?.id === item.id ? edit.draft : null}
                      focused={focusedId === item.id}
                      reveal={focusedByKey}
                      saving={busyIds.has(item.id)}
                      duplicate={duplicates.has(item.id)}
                      decided={decided.has(item.id)}
                      problem={
                        unsaved.has(item.id) ? (actionMessage ?? 'Try again in a moment.') : null
                      }
                    />,
                  ];
                })}
              </ul>
            )}
            <p className="keys-hint">
              Keys: arrows to move, <kbd>A</kbd> approve, <kbd>R</kbd> reject, <kbd>E</kbd> edit.
            </p>
          </>
        )
      )}

      <div className="dock" data-open={ticked.length > 0} inert={ticked.length === 0}>
        <p>
          {ticked.length} selected
          {hidden > 0 && ` (${hidden} more not on screen, left as they are)`}
        </p>
        <Button variant="ghost" onClick={() => setTicks(NONE)} disabled={bulkBusy}>
          Clear selection
        </Button>
        {tab !== 'rejected' && (
          <Button onClick={() => setRejecting(true)} disabled={bulkBusy}>
            Reject selected
          </Button>
        )}
        {tab !== 'approved' && (
          <Button
            variant="primary"
            onClick={() => void decideMany(ticked, 'approved')}
            loading={bulkBusy}
            loadingLabel="Saving…"
          >
            Approve selected
          </Button>
        )}
      </div>

      <ConfirmDialog
        open={rejecting}
        title={`Reject ${ticked.length} question${ticked.length === 1 ? '' : 's'}?`}
        description="They will not be used. You can find them again under Rejected."
        confirmLabel="Reject"
        onConfirm={() => {
          setRejecting(false);
          void decideMany(ticked, 'rejected');
        }}
        onCancel={() => setRejecting(false)}
      />

      <ConfirmDialog
        open={removing !== null}
        tone="danger"
        title={`Delete question ${removing?.number}?`}
        description={`“${removing?.question}” will be gone for good. The questions after it each move up by one number, so a list you downloaded before will not match.`}
        confirmLabel="Delete"
        busy={removal.busy}
        onConfirm={() => void remove()}
        onCancel={() => setRemoving(null)}
      >
        {removal.problem && (
          <p className="question__problem" role="alert">
            {removal.problem}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}

/** The run of questions about one fact that starts here, or null. */
function sameFact(items: CourseQuestion[], index: number): CourseQuestion[] | null {
  const { factId } = items[index]!;
  if (!factId || items[index - 1]?.factId === factId) {
    return null;
  }
  let end = index + 1;
  while (items[end]?.factId === factId) {
    end += 1;
  }
  return end - index > 1 ? items.slice(index, end) : null;
}

function CategoryFilter({
  categories,
  value,
  onChange,
}: {
  categories: string[];
  value: string;
  onChange: (category: string) => void;
}) {
  const { open, setOpen, rootRef, buttonRef } = usePopup();
  return (
    <div ref={rootRef} className="popup-root">
      <button
        ref={buttonRef}
        type="button"
        className="ui-button ui-button--secondary ui-button--md"
        aria-expanded={open}
        data-active={value !== ''}
        onClick={() => setOpen(!open)}
      >
        {value ? `Filter: ${value}` : 'Filter'}
      </button>
      <div className="popup popup--right popup--long" data-open={open} inert={!open}>
        {['', ...categories].map((category) => (
          <button
            key={category}
            type="button"
            aria-pressed={category === value}
            onClick={() => {
              onChange(category);
              setOpen(false);
              buttonRef.current?.focus();
            }}
          >
            {category || 'Every category'}
            {category === value && <Icon name="success" size={16} />}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Why the list is empty, and the way out of it. */
function NothingShown({
  all,
  tab,
  search,
  filtered,
  onOpenTab,
  onClear,
}: {
  all: CourseQuestion[];
  tab: QuestionTab;
  search: string;
  filtered: boolean;
  onOpenTab: (tab: QuestionTab) => void;
  onClear: () => void;
}) {
  if (!filtered) {
    return (
      <p className="list-empty">
        {tab === 'review' ? 'Nothing is waiting for you.' : `No ${tab} questions.`}
      </p>
    );
  }
  // Looked up by number, but it is under another tab: say which.
  const numbers = numbersIn(search);
  const elsewhere = numbers ? all.filter((item) => numbers.has(item.number)) : [];
  const other = elsewhere[0]?.tab;
  return (
    <div className="list-empty">
      <p>
        {other
          ? elsewhere.length === 1
            ? `Question ${elsewhere[0]!.number} is under ${QUESTION_TABS.find(({ id }) => id === other)!.label}.`
            : 'Those questions are under other tabs.'
          : 'Nothing matches.'}
      </p>
      {other ? (
        <Button
          variant="primary"
          onClick={() => onOpenTab(elsewhere.every((item) => item.tab === other) ? other : 'all')}
        >
          {elsewhere.length === 1 ? 'Show it' : 'Show them'}
        </Button>
      ) : (
        <Button onClick={onClear}>Clear search and filter</Button>
      )}
    </div>
  );
}
