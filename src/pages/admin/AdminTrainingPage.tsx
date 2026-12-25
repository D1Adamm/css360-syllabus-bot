import { useCallback, useEffect, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Callout } from '../../components/ui/Callout';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { formatCourseHeading } from '../../lib/courseLabels';
import { PageHeader } from '../../components/ui/PageHeader';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { StatusPill } from '../../components/ui/StatusPill';
import { TrainingJobs } from '../../components/admin/TrainingJobs';
import { useCourseExampleCounts } from '../../hooks/useCourseExampleCounts';
import { useCourses } from '../../hooks/useCourses';
import { fetchCourseModel, getDisplayVersion } from '../../lib/courseModelDb';
import {
  createCourseModelRequest,
  DuplicateModelRequestError,
  fetchCourseModelRequest,
  updateCourseModelRequest,
} from '../../lib/courseModelRequestDb';
import { countExamples } from '../../lib/exampleCounts';
import { RECOMMENDED_APPROVED_EXAMPLES, canRequestCourseModel } from '../../lib/modelStatus';
import {
  canQueueNewVersion,
  canQueueTraining,
  canRetryTraining,
  findRetryTargetRun,
  lastTrainedExampleCount,
  prepareAndReplaceWaitingRun,
  queueNewVersionForRequest,
  queueTrainingForRequest,
  retryTrainingForRequest,
  waitingRunIsOutOfDate,
  type ReplaceWaitingRunResult,
} from '../../lib/queueTraining';
import {
  fetchCourseTrainingRuns,
  findRunHoldingDataset,
} from '../../lib/trainingRunDb';
import {
  datasetRefForCourse,
  InsufficientApprovedExamplesError,
  prepareTrainingDataForRequest,
} from '../../lib/prepareTrainingData';
import type {
  CourseModelRequest,
  CourseModelRequestPreparation,
  TrainingRun,
} from '../../types';
import {
  ApiError,
  exportApprovedCourseSeeds,
  getApprovedExportStatus,
  listCourseSeeds,
  prepareTrainingSplit,
  splitSummaryDetails,
} from '../../lib/api';

/** The first twelve hex digits: enough to match against a run or a manifest. */
function shortDigest(digest: string): string {
  return digest.slice(0, 12);
}

/**
 * What the backend's per-record length check found, in the operator's words.
 * Training refuses oversized examples rather than truncating them silently, so
 * this is a to-do, not a footnote.
 */
function oversizedNote(count: number, maxSeqLength: number | null): string {
  const window = maxSeqLength ? `${maxSeqLength}-token` : 'training';
  return (
    `${count} example${count === 1 ? '' : 's'} may not fit the ${window} window. ` +
    'Training refuses the dataset until they are shortened, rejected, or dropped ' +
    'explicitly (--on-oversized drop); see lengthCheck in the split manifest.'
  );
}

/** What one preparation produced, in a sentence. */
function describePreparation(preparation: CourseModelRequestPreparation): string {
  return (
    `Prepared ${preparation.trainExamples} train / ` +
    `${preparation.validationExamples} validation from ` +
    `${preparation.sourceApprovedExampleCount} approved.` +
    (preparation.datasetSha256
      ? ` Dataset ${shortDigest(preparation.datasetSha256)}.`
      : '') +
    (preparation.oversizedExamples
      ? ` ${oversizedNote(preparation.oversizedExamples, null)}`
      : '')
  );
}

function describeReplacement(result: ReplaceWaitingRunResult): string {
  return (
    `${describePreparation(result.preparation)} Replaced waiting run ` +
    `${result.supersededRunId} with ${result.run.runId}, which uses this data.`
  );
}

const QUEUE_UNREADABLE =
  'Could not check whether a training run is waiting on this data, so nothing was changed. Try again.';

async function fetchWaitingRun(courseId: string): Promise<TrainingRun | undefined> {
  return (await fetchCourseTrainingRuns(courseId)).find((run) => run.state === 'queued');
}

/**
 * Asked before anything changes the data a waiting run depends on.
 *
 * The run is pinned to the files as they are, so there is no such thing as
 * changing them and keeping it. The choice is both or neither.
 */
function ReplaceWaitingRunDialog({
  runId,
  busy,
  onConfirm,
  onCancel,
}: {
  /** The waiting run, or null while nothing is being asked. */
  runId: string | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <ConfirmDialog
      open={runId !== null}
      title="Replace the waiting training run?"
      description={
        `Run ${runId} is waiting and can only train on the data it was queued with. ` +
        'If you continue, the training data is prepared again from every approved ' +
        'example, that run is retired and kept in the history, and a new run is ' +
        'queued in its place with the new data.'
      }
      confirmLabel="Prepare again and replace the run"
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

/**
 * Dataset export and train/validation split.
 *
 * These two actions used to sit on the professor review page, where they
 * exposed dataset mechanics and absolute server paths to someone reviewing
 * course content. They are unchanged here — same endpoints, same request
 * bodies, same gating on an existing approved export — just relocated to the
 * audience they were always meant for.
 */

interface CourseTrainingState {
  hasExport: boolean;
  exampleCount: number;
  busy: 'export' | 'split' | 'replace' | null;
  message: string | null;
  error: boolean;
}

const INITIAL: CourseTrainingState = {
  hasExport: false,
  exampleCount: 0,
  busy: null,
  message: null,
  error: false,
};

function CourseTrainingRow({
  courseId,
  name,
  onRequestPreparationUpdated,
}: {
  courseId: string;
  name: string;
  /** Called once a new split has been recorded on the course's model request. */
  onRequestPreparationUpdated: () => void;
}) {
  const [state, setState] = useState<CourseTrainingState>(INITIAL);
  // Approved counts come from the examples' review status, never from whether
  // an export file happens to exist — an export can be stale, missing, or made
  // before the last few approvals.
  const countsState = useCourseExampleCounts(courseId);
  const counts = countsState.status === 'ready' ? countsState.counts : null;

  const refreshStatus = useCallback(async () => {
    try {
      const status = await getApprovedExportStatus(courseId);
      setState((current) => ({
        ...current,
        hasExport: Boolean(status.exists),
        exampleCount: Number(status.exampleCount) || 0,
      }));
    } catch {
      setState((current) => ({ ...current, hasExport: false, exampleCount: 0 }));
    }
  }, [courseId]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  // The waiting run a change to the data would break, while that is being asked.
  const [replacing, setReplacing] = useState<string | null>(null);

  /**
   * Change the prepared data, unless a run is waiting on it.
   *
   * Read fresh: this list does not know the queue, and a run may have been
   * queued since the page loaded. When it cannot be read nothing is changed. A
   * run that is past waiting is the backend's to refuse, and it does.
   */
  async function changeData(kind: 'export' | 'split', change: () => Promise<void>) {
    setState((current) => ({ ...current, busy: kind, message: null, error: false }));
    let waiting: TrainingRun | undefined;
    try {
      waiting = await fetchWaitingRun(courseId);
    } catch {
      setState((current) => ({
        ...current,
        busy: null,
        message: QUEUE_UNREADABLE,
        error: true,
      }));
      return;
    }
    if (waiting) {
      setState((current) => ({ ...current, busy: null }));
      setReplacing(waiting.runId);
      return;
    }
    await change();
  }

  async function handleReplace() {
    setReplacing(null);
    setState((current) => ({ ...current, busy: 'replace', message: null, error: false }));
    try {
      const message = describeReplacement(await prepareAndReplaceWaitingRun(courseId));
      setState((current) => ({ ...current, busy: null, message, error: false }));
    } catch (error) {
      setState((current) => ({
        ...current,
        busy: null,
        message: error instanceof Error ? error.message : 'Replacing the run failed.',
        error: true,
      }));
    }
    await refreshStatus();
    onRequestPreparationUpdated();
  }

  async function handleExport() {
    setState((current) => ({ ...current, busy: 'export', message: null, error: false }));
    try {
      const response = await exportApprovedCourseSeeds(courseId);
      const count =
        Number(response.summary?.validatedCount) ||
        Number(response.summary?.exportedCount) ||
        Number(response.summary?.approvedCount) ||
        0;
      const path = String(
        response.summary?.exportPath || response.summary?.files?.finetuneJsonl || '',
      ).trim();
      setState((current) => ({
        ...current,
        busy: null,
        hasExport: true,
        message: `Training dataset created from ${count} approved example${
          count === 1 ? '' : 's'
        }${path ? ` → ${path}` : ''}`,
        error: false,
      }));
      await refreshStatus();
    } catch (error) {
      setState((current) => ({
        ...current,
        busy: null,
        message: error instanceof ApiError ? error.message : 'Export failed.',
        error: true,
      }));
    }
  }

  async function handleSplit() {
    setState((current) => ({ ...current, busy: 'split', message: null, error: false }));
    let train: number;
    let validation: number;
    let splitSeed: unknown;
    let sourceExamples: number | null;
    let details: ReturnType<typeof splitSummaryDetails>;
    try {
      const response = await prepareTrainingSplit(courseId);
      train = Number(response.summary?.trainExamples) || 0;
      validation = Number(response.summary?.validationExamples) || 0;
      splitSeed = response.summary?.splitSeed;
      details = splitSummaryDetails(response.summary);
      // The approved examples the split actually read (the export), which can
      // differ from the live review count if examples were approved since.
      const source = response.summary?.sourceExamples;
      sourceExamples =
        typeof source === 'number' && Number.isInteger(source) && source >= 0 ? source : null;
    } catch (error) {
      setState((current) => ({
        ...current,
        busy: null,
        message:
          error instanceof ApiError ? error.message : 'Prepare training split failed.',
        error: true,
      }));
      return;
    }

    const prepared =
      `Prepared split: ${train} train, ${validation} validation` +
      (details.datasetSha256 ? ` · dataset ${shortDigest(details.datasetSha256)}` : '') +
      (details.oversizedExamples > 0
        ? ` · ${oversizedNote(details.oversizedExamples, details.maxSeqLength)}`
        : '');
    const stale =
      `${prepared}, but this course's model request still records the previous split.`;

    /*
     * Record the new split on the course's model request.
     *
     * Queue training reads `request.preparation`, and the backend refuses a run
     * whose recorded counts are not those of the files. Only `preparation` is
     * sent: status, the current run pointer, runs and registered versions are
     * left exactly as they are.
     */
    const approvedSource = sourceExamples ?? counts?.approved ?? null;
    if (approvedSource === null) {
      // Never record a guessed approved count.
      setState((current) => ({
        ...current,
        busy: null,
        message: `${stale} The approved count could not be read; prepare the split again.`,
        error: true,
      }));
      return;
    }

    const preparation: CourseModelRequestPreparation = {
      preparedAt: new Date().toISOString(),
      sourceApprovedExampleCount: approvedSource,
      datasetRef: datasetRefForCourse(courseId),
      trainExamples: train,
      validationExamples: validation,
      ...(Number.isFinite(Number(splitSeed)) ? { splitSeed: Number(splitSeed) } : {}),
      ...(details.datasetSha256 ? { datasetSha256: details.datasetSha256 } : {}),
      ...(details.oversizedExamples > 0 ? { oversizedExamples: details.oversizedExamples } : {}),
    };

    try {
      await updateCourseModelRequest(courseId, { preparation });
    } catch (error) {
      if (error instanceof Error && 'status' in error && error.status === 404) {
        // No request row yet: nothing to keep in step.
        setState((current) => ({ ...current, busy: null, message: prepared, error: false }));
        return;
      }
      setState((current) => ({
        ...current,
        busy: null,
        message: `${stale} ${error instanceof Error ? error.message : 'Updating the request failed.'}`,
        error: true,
      }));
      return;
    }

    setState((current) => ({
      ...current,
      busy: null,
      message: `${prepared} · model request updated`,
      error: false,
    }));
    onRequestPreparationUpdated();
  }

  const busy = state.busy !== null;

  return (
    <li className="admin-row admin-row--stacked">
      <div className="admin-row__main">
        <p className="admin-row__label">{name}</p>
        <p className="admin-row__value">
          <code>{courseId}</code>
        </p>
        <p className="ui-text-xs ui-text-muted">
          {counts
            ? `${counts.approved} approved example${counts.approved === 1 ? '' : 's'}`
            : countsState.status === 'loading'
              ? 'Counting approved examples…'
              : 'Approved count unavailable'}
        </p>
        <p className="ui-text-xs ui-text-muted">
          Training dataset:{' '}
          {state.hasExport ? (
            <strong>{state.exampleCount} examples</strong>
          ) : (
            'Not created'
          )}
        </p>
        {state.message && (
          <p
            className={`ui-text-xs ${state.error ? 'admin-row__error' : 'ui-text-muted'}`}
            role={state.error ? 'alert' : 'status'}
          >
            {state.message}
          </p>
        )}
      </div>

      <div className="admin-row__actions">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void changeData('export', handleExport)}
          loading={state.busy === 'export' || state.busy === 'replace'}
          loadingLabel="Building…"
          disabled={busy}
        >
          {state.hasExport ? 'Rebuild dataset' : 'Create training dataset'}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void changeData('split', handleSplit)}
          loading={state.busy === 'split'}
          loadingLabel="Preparing…"
          disabled={busy || !state.hasExport}
          title={
            state.hasExport
              ? 'Create deterministic train/validation files from the training dataset'
              : 'Create the training dataset first'
          }
        >
          Prepare training split
        </Button>
      </div>

      <ReplaceWaitingRunDialog
        runId={replacing}
        busy={busy}
        onConfirm={() => void handleReplace()}
        onCancel={() => setReplacing(null)}
      />
    </li>
  );
}

interface RequestRow {
  courseId: string;
  name: string;
  request: CourseModelRequest;
  /** This course's training runs, newest last. */
  runs: TrainingRun[];
}

/**
 * A course with no request row that could be given one.
 *
 * Only courses that pass the Professor Model page's own offer rule end up
 * here, so the admin can never request something the professor could not.
 */
interface RequestCandidate {
  courseId: string;
  name: string;
  approved: number;
}

/**
 * Whether a course with no request row should be offered a first request.
 *
 * Reads the registry and the approved count, then defers to
 * `canRequestCourseModel` — the same rule the Professor Model page uses. Any
 * read failure means no offer: a course whose model or examples could not be
 * checked must not get a button that might duplicate work already done.
 */
async function readRequestCandidate(
  courseId: string,
  name: string,
): Promise<RequestCandidate | null> {
  try {
    const [registry, seeds] = await Promise.all([
      fetchCourseModel(courseId),
      listCourseSeeds(courseId),
    ]);
    const approved = countExamples(seeds.seeds || []).approved;
    const offer = canRequestCourseModel({
      // The activated version, else the newest — the same input the professor
      // Model page gives this helper, so the two cannot offer differently.
      version: registry ? getDisplayVersion(registry) : null,
      request: null,
      approved,
    });
    return offer ? { courseId, name, approved } : null;
  } catch {
    return null;
  }
}

function requestTone(status: CourseModelRequest['status']) {
  switch (status) {
    case 'requested':
      return 'info' as const;
    case 'preparing':
    case 'training':
      return 'progress' as const;
    case 'ready':
      return 'success' as const;
    case 'failed':
      return 'danger' as const;
    default:
      return 'neutral' as const;
  }
}

/**
 * How much of the approved set the last model has not seen, in a sentence.
 *
 * A difference between two counts, and worded as one: an example can also have
 * been edited or replaced, which no count shows.
 */
function describeNewExamples(approvedNow: number | null, trainedOn: number | null): string {
  if (approvedNow === null) {
    return 'The approved examples could not be counted just now.';
  }
  const now = `${approvedNow} example${approvedNow === 1 ? ' is' : 's are'} approved now`;
  if (trainedOn === null) {
    return `${now}.`;
  }
  const difference = approvedNow - trainedOn;
  if (difference === 0) {
    return `${now}, the same number the last model was trained from.`;
  }
  return (
    `${now}, ${Math.abs(difference)} ${difference > 0 ? 'more' : 'fewer'} than the ` +
    `${trainedOn} the last model was trained from.`
  );
}

/** Newest run first — that is the one an operator is asking about. */
function latestRun(runs: TrainingRun[]): TrainingRun | null {
  return runs.length > 0 ? runs[runs.length - 1]! : null;
}

/**
 * Everything before the newest run, newest first.
 *
 * Rendered because a retry retires a run rather than removing it, and an
 * operator asking "what happened to job 253552?" has to be able to find it
 * here rather than in SQL.
 */
function previousRuns(runs: TrainingRun[]): TrainingRun[] {
  return runs.slice(0, -1).reverse();
}

function runTone(state: TrainingRun['state']) {
  switch (state) {
    case 'queued':
      return 'info' as const;
    case 'claimed':
    case 'submitted':
    case 'training':
      return 'progress' as const;
    case 'succeeded':
      return 'success' as const;
    case 'failed':
      return 'danger' as const;
    default:
      return 'neutral' as const;
  }
}

/**
 * Model requests professors have submitted, and the runs queued for them.
 *
 * Queueing is the whole of this page's involvement in training. It writes a run
 * to the `training_runs` queue and stops — no connection is held open,
 * nothing is submitted from here, and no job id is invented. The run is picked
 * up later on the cluster by someone who has logged in the normal way.
 *
 * This replaced a Start training button that called the backend, which would
 * have had to reach the cluster non-interactively. It could not, so the control
 * was permanently disabled; a queue entry needs nothing interactive at all.
 */
function OutstandingRequests({ refreshKey }: { refreshKey: number }) {
  const { state: courses } = useCourses();
  const [rows, setRows] = useState<RequestRow[] | null>(null);
  const [candidates, setCandidates] = useState<RequestCandidate[]>([]);
  const [requesting, setRequesting] = useState<string | null>(null);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [queueing, setQueueing] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  /*
   * The course whose retry is awaiting confirmation.
   *
   * Retry is not undoable from this page: it retires the run this course is
   * waiting on and queues a replacement. That earns a confirmation step, and a
   * focus-trapped dialog rather than `window.confirm`, matching every other
   * destructive action in the application.
   */
  const [confirming, setConfirming] = useState<RequestRow | null>(null);
  /*
   * The course whose retrain is awaiting confirmation.
   *
   * Kept separate from `confirming` rather than sharing one dialog: the two
   * actions read almost identically in a list and do opposite things to a
   * course's history. Retry retires the run a course is waiting on; retraining
   * leaves every finished run exactly where it is. A shared piece of state
   * would make the wrong dialog a one-character mistake.
   */
  const [confirmingRetrain, setConfirmingRetrain] = useState<{
    row: RequestRow;
    /** Approved examples right now, or null when they could not be counted. */
    approvedNow: number | null;
  } | null>(null);
  /** The course whose approved examples are being counted for that dialog. */
  const [counting, setCounting] = useState<string | null>(null);
  /** The course whose waiting run would be replaced by preparing again. */
  const [confirmingReplace, setConfirmingReplace] = useState<{
    courseId: string;
    runId: string;
  } | null>(null);
  const [messages, setMessages] = useState<Record<string, string>>({});
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (courses.status !== 'ready') {
      return;
    }

    let cancelled = false;

    void Promise.all(
      courses.courses.map(async ({ courseId, metadata }) => {
        const name = formatCourseHeading(metadata.name, metadata.title);
        let request: CourseModelRequest | null;
        try {
          request = await fetchCourseModelRequest(courseId);
        } catch {
          // Unreadable is not "none": no row, and no offer to create one.
          return { row: null, candidate: null };
        }
        if (!request) {
          return { row: null, candidate: await readRequestCandidate(courseId, name) };
        }
        // A course's queue is read separately from its request: the two are
        // different records on purpose, and a queue that cannot be read must
        // not hide the request.
        const runs = await fetchCourseTrainingRuns(courseId).catch(() => []);
        return { row: { courseId, name, request, runs }, candidate: null };
      }),
    ).then((result) => {
      if (!cancelled) {
        setRows(
          result
            .map(({ row }) => row)
            .filter((row): row is RequestRow => row !== null),
        );
        setCandidates(
          result
            .map(({ candidate }) => candidate)
            .filter((candidate): candidate is RequestCandidate => candidate !== null),
        );
      }
    });

    return () => {
      cancelled = true;
    };
  }, [courses, reload, refreshKey]);

  /**
   * Creates the first model request for a course, on the admin's behalf.
   *
   * The same POST the Professor Model page makes, through the same client. The
   * backend still refuses a second active request with a 409, so a professor
   * and an admin clicking at once produce exactly one row. Afterwards the
   * page re-reads, and the course moves into Model requests, where the normal
   * prepare-and-queue controls take over.
   */
  async function requestModel(candidate: RequestCandidate) {
    setRequesting(candidate.courseId);
    setMessages((current) => ({ ...current, [candidate.courseId]: '' }));

    try {
      await createCourseModelRequest(candidate.courseId, candidate.approved);
      setMessages((current) => ({
        ...current,
        [candidate.courseId]:
          `Requested a model from ${candidate.approved} approved examples. ` +
          'Prepare the training data next.',
      }));
    } catch (error) {
      setMessages((current) => ({
        ...current,
        [candidate.courseId]:
          error instanceof DuplicateModelRequestError
            ? 'A request for this course is already in progress.'
            : error instanceof Error
              ? error.message
              : 'Requesting a model failed.',
      }));
    } finally {
      setRequesting(null);
      setReload((current) => current + 1);
    }
  }

  /**
   * Prepare again, unless a run is waiting on the data: then ask first.
   *
   * The queue is read fresh, not from this page: a run may have been queued
   * since it loaded, and a queue that could not be read then shows as empty.
   */
  async function askToPrepare(courseId: string) {
    setPreparing(courseId);
    setMessages((current) => ({ ...current, [courseId]: '' }));
    let waiting: TrainingRun | undefined;
    try {
      waiting = await fetchWaitingRun(courseId);
    } catch {
      setPreparing(null);
      setMessages((current) => ({ ...current, [courseId]: QUEUE_UNREADABLE }));
      return;
    }
    if (waiting) {
      setPreparing(null);
      setConfirmingReplace({ courseId, runId: waiting.runId });
      return;
    }
    await prepare(courseId);
  }

  /*
   * Runs the existing export + split endpoints for one course and records the
   * result on that course's request. Nothing is submitted or trained.
   */
  async function prepare(courseId: string, { replaceWaiting = false } = {}) {
    setConfirmingReplace(null);
    setPreparing(courseId);
    setMessages((current) => ({ ...current, [courseId]: '' }));

    try {
      const message = replaceWaiting
        ? describeReplacement(await prepareAndReplaceWaitingRun(courseId))
        : describePreparation((await prepareTrainingDataForRequest(courseId)).preparation);
      setMessages((current) => ({ ...current, [courseId]: message }));
    } catch (error) {
      setMessages((current) => ({
        ...current,
        [courseId]:
          error instanceof InsufficientApprovedExamplesError
            ? error.message
            : error instanceof Error
              ? error.message
              : 'Preparation failed.',
      }));
    } finally {
      setPreparing(null);
      // Pick up the request's new status and metadata.
      setReload((current) => current + 1);
    }
  }

  /**
   * Writes a queued run for one prepared request.
   *
   * This is where the browser's durable responsibility ends. Nothing after this
   * depends on the tab staying open.
   */
  async function queue(courseId: string, request: RequestRow['request']) {
    setQueueing(courseId);
    setMessages((current) => ({ ...current, [courseId]: '' }));

    try {
      const { run } = await queueTrainingForRequest(courseId, request);
      setMessages((current) => ({
        ...current,
        [courseId]:
          `Queued ${run.mode} run ${run.runId}. It will be picked up the next ` +
          'time the queue is run on the cluster.',
      }));
    } catch (error) {
      setMessages((current) => ({
        ...current,
        [courseId]: error instanceof Error ? error.message : 'Queueing failed.',
      }));
    } finally {
      setQueueing(null);
      setReload((current) => current + 1);
    }
  }

  /**
   * Retires a course's stale run and queues a replacement for the same data.
   *
   * The whole decision happens on the backend, in one transaction under a row
   * lock. This sends the course id and nothing else — which run is retired,
   * whether it may be, and what the replacement inherits are all things a
   * browser can only know as of its last read.
   */
  async function retry(row: RequestRow) {
    setConfirming(null);
    setRetrying(row.courseId);
    setMessages((current) => ({ ...current, [row.courseId]: '' }));

    try {
      const { run, supersededRunId } = await retryTrainingForRequest(row.courseId);
      setMessages((current) => ({
        ...current,
        [row.courseId]:
          `Retired ${supersededRunId} and queued ${run.mode} run ${run.runId}. ` +
          'It will be picked up the next time the queue is run on the cluster.',
      }));
    } catch (error) {
      setMessages((current) => ({
        ...current,
        [row.courseId]: error instanceof Error ? error.message : 'Retry failed.',
      }));
    } finally {
      setRetrying(null);
      // Re-read the request and the queue so the retired run, the new queued
      // run and the cleared job metadata all come from storage, not from here.
      setReload((current) => current + 1);
    }
  }

  /** Counts what is approved now, so the dialog can say what would be new. */
  async function askToTrainNewVersion(row: RequestRow) {
    setCounting(row.courseId);
    let approvedNow: number | null = null;
    try {
      approvedNow = countExamples((await listCourseSeeds(row.courseId)).seeds || []).approved;
    } catch {
      // The dialog says the count is missing; preparing counts again anyway.
    } finally {
      setCounting(null);
    }
    if (approvedNow !== null && approvedNow < RECOMMENDED_APPROVED_EXAMPLES) {
      const refusal = new InsufficientApprovedExamplesError(
        approvedNow,
        RECOMMENDED_APPROVED_EXAMPLES,
      );
      setMessages((current) => ({ ...current, [row.courseId]: refusal.message }));
      return;
    }
    setConfirmingRetrain({ row, approvedNow });
  }

  /**
   * Prepares the data again and queues a fresh run for a course that already
   * finished one.
   *
   * Nothing existing is touched. The previous run keeps its state and its job
   * id, its registered model version stays current and stays published, and
   * this adds one queued run beside them.
   */
  async function trainNewVersion(row: RequestRow) {
    setConfirmingRetrain(null);
    setQueueing(row.courseId);
    setMessages((current) => ({ ...current, [row.courseId]: '' }));

    try {
      const { run, preparation } = await queueNewVersionForRequest(row.courseId, row.request);
      setMessages((current) => ({
        ...current,
        [row.courseId]:
          `${describePreparation(preparation)} Queued ${run.mode} run ${run.runId} ` +
          'for a new version. Earlier runs and the current model version are unchanged.' +
          (preparation.oversizedExamples
            ? ' Deal with the long examples and prepare again before running the queue.'
            : ' It will be picked up the next time the queue is run on the cluster.'),
      }));
    } catch (error) {
      setMessages((current) => ({
        ...current,
        [row.courseId]:
          error instanceof Error ? error.message : 'Queueing failed.',
      }));
    } finally {
      setQueueing(null);
      setReload((current) => current + 1);
    }
  }

  const outstanding = (rows ?? []).filter(
    (row) => row.request.status !== 'ready' && row.request.status !== 'failed',
  );
  const recent = (rows ?? []).filter(
    (row) => row.request.status === 'ready' || row.request.status === 'failed',
  );

  return (
    <section className="ui-stack ui-stack--snug">
      <SectionHeader
        title="Model requests"
        description="Submitted by professors, or requested here for an eligible course. Prepare the data, then queue a training run."
        divider
      />

      {rows === null ? (
        <p className="ui-text-muted" role="status" aria-live="polite">
          Reading course requests…
        </p>
      ) : outstanding.length === 0 && recent.length === 0 ? (
        <EmptyState
          title="No model requests"
          description="A professor with enough approved examples and no model can request one from their course's Model page."
        />
      ) : (
        <ul className="admin-rows" aria-label="Model requests">
          {[...outstanding, ...recent].map((row) => (
            <li key={row.courseId} className="admin-row admin-row--stacked">
              <div className="admin-row__main">
                <p className="admin-row__label">{row.name}</p>
                <p className="admin-row__value">
                  <code>{row.courseId}</code>
                </p>
                <p className="ui-text-xs ui-text-muted">
                  {row.request.approvedExampleCount} approved example
                  {row.request.approvedExampleCount === 1 ? '' : 's'} at request ·
                  requested {new Date(row.request.requestedAt).toLocaleString()}
                  {row.request.updatedAt !== row.request.requestedAt
                    ? ` · updated ${new Date(row.request.updatedAt).toLocaleString()}`
                    : ''}
                </p>
                <p className="ui-text-xs ui-text-muted">
                  Training data:{' '}
                  {row.request.preparation ? (
                    <>
                      <strong>prepared</strong> ·{' '}
                      {row.request.preparation.trainExamples} train /{' '}
                      {row.request.preparation.validationExamples} validation ·{' '}
                      from {row.request.preparation.sourceApprovedExampleCount}{' '}
                      approved ·{' '}
                      <code>{row.request.preparation.datasetRef}</code>
                      {row.request.preparation.datasetSha256 ? (
                        <>
                          {' '}· dataset{' '}
                          <code>{shortDigest(row.request.preparation.datasetSha256)}</code>
                        </>
                      ) : null}{' '}
                      · {new Date(row.request.preparation.preparedAt).toLocaleString()}
                    </>
                  ) : (
                    'not prepared'
                  )}
                </p>
                {row.request.preparation?.oversizedExamples ? (
                  <p className="admin-row__error">
                    {oversizedNote(row.request.preparation.oversizedExamples, null)}
                  </p>
                ) : null}
                {row.request.training && (
                  <p className="ui-text-xs ui-text-muted">
                    Training job: <code>{row.request.training.jobId}</code> ·{' '}
                    {row.request.training.mode} ·{' '}
                    {row.request.training.trainExamples} train /{' '}
                    {row.request.training.validationExamples} validation ·
                    submitted{' '}
                    {new Date(row.request.training.submittedAt).toLocaleString()}
                  </p>
                )}
                {(() => {
                  const run = latestRun(row.runs);
                  if (!run) {
                    return null;
                  }
                  return (
                    <p className="ui-text-xs ui-text-muted">
                      Training run: <code>{run.runId}</code> · {run.state} ·{' '}
                      {run.mode} · {run.trainExamples} train /{' '}
                      {run.validationExamples} validation · queued{' '}
                      {new Date(run.enqueuedAt).toLocaleString()}
                      {run.datasetSha256 ? ` · dataset ${shortDigest(run.datasetSha256)}` : ''}
                      {run.jobId ? ` · job ${run.jobId}` : ''}
                      {run.attempt > 0
                        ? ` · attempt ${run.attempt}`
                        : ''}
                      {run.claim
                        ? ` · held by ${run.claim.owner} until ${new Date(
                            run.claim.expiresAt,
                          ).toLocaleString()}`
                        : ''}
                      {run.error ? ` · ${run.error}` : ''}
                    </p>
                  );
                })()}
                {previousRuns(row.runs).map((run) => (
                  <p key={run.runId} className="ui-text-xs ui-text-muted">
                    Earlier run: <code>{run.runId}</code> · {run.state}
                    {run.jobId ? ` · job ${run.jobId}` : ''}
                    {run.error ? ` · ${run.error}` : ''}
                  </p>
                ))}
                {row.request.preparationError && (
                  <p className="admin-row__error">
                    Last attempt: {row.request.preparationError}
                  </p>
                )}
                {row.request.launchError && (
                  <p className="admin-row__error">
                    Last launch attempt: {row.request.launchError}
                  </p>
                )}
                {row.request.failureMessage && (
                  <p className="admin-row__error">{row.request.failureMessage}</p>
                )}
                {messages[row.courseId] && (
                  <p className="ui-text-xs ui-text-muted" role="status">
                    {messages[row.courseId]}
                  </p>
                )}
              </div>
              <div className="admin-row__actions">
                <StatusPill tone={requestTone(row.request.status)}>
                  {row.request.status}
                </StatusPill>
                {latestRun(row.runs) && (
                  <StatusPill tone={runTone(latestRun(row.runs)!.state)}>
                    run {latestRun(row.runs)!.state}
                  </StatusPill>
                )}
                {/* Only an outstanding, non-terminal request can be prepared.
                    Re-preparing after a change to the approved set is allowed —
                    the export and split are both idempotent overwrites — but
                    not while a worker holds the prepared files (a claimed,
                    submitted or training run): the backend refuses the rewrite
                    (audit finding B10). A merely queued run does not block it,
                    but it is pinned to its digest, so preparing again asks first
                    and then replaces it. */}
                {row.request.status !== 'ready' &&
                  row.request.status !== 'failed' &&
                  !row.request.training &&
                  findRunHoldingDataset(row.runs) && (
                    <p className="ui-text-xs ui-text-muted" role="note">
                      Training data is in use by the{' '}
                      {findRunHoldingDataset(row.runs)!.state} run above. Re-prepare once
                      it finishes; Retry appears if its lease or its reports lapse.
                    </p>
                  )}
                {/* For every request, finished ones included: a run that
                    cannot train is worth knowing about before someone signs in
                    to the cluster to run the queue. */}
                {row.runs.some(waitingRunIsOutOfDate) && (
                  <p className="admin-row__error" role="note">
                    The training data has changed since the waiting run was queued, so
                    the cluster will refuse it. Retry training prepares the data again
                    and replaces the run.
                  </p>
                )}
                {row.request.status !== 'ready' &&
                  row.request.status !== 'failed' &&
                  !row.request.training &&
                  !findRunHoldingDataset(row.runs) && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void askToPrepare(row.courseId)}
                      loading={preparing === row.courseId}
                      loadingLabel="Preparing…"
                      disabled={
                        preparing !== null || queueing !== null || retrying !== null
                      }
                    >
                      {row.request.preparation
                        ? 'Re-prepare training data'
                        : 'Prepare training data'}
                    </Button>
                  )}

                {/* Only a prepared request with no outstanding run can be
                    queued. Nothing is submitted here; the run waits. */}
                {canQueueTraining(row.request, row.runs) && (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => void queue(row.courseId, row.request)}
                    loading={queueing === row.courseId}
                    loadingLabel="Queueing…"
                    disabled={
                      preparing !== null || queueing !== null || retrying !== null
                    }
                    title="Add a training run to this course's queue. It is picked up on the cluster later."
                  >
                    Queue training
                  </Button>
                )}

                {/* Training again for a course that already finished once.
                    Distinct from Retry, which retires the run a course is
                    waiting on: this supersedes nothing and leaves every
                    finished run and registered version exactly as they are. */}
                {canQueueNewVersion(row.request, row.runs) && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void askToTrainNewVersion(row)}
                    loading={queueing === row.courseId || counting === row.courseId}
                    loadingLabel={counting === row.courseId ? 'Checking…' : 'Queueing…'}
                    disabled={
                      preparing !== null ||
                      queueing !== null ||
                      retrying !== null ||
                      counting !== null
                    }
                    title="Prepare the data again from everything approved now, then queue another training run. Existing runs and model versions are kept."
                  >
                    Train new version
                  </Button>
                )}

                {/* The recovery path for a run this application still believes
                    is active when it is not — a cluster job that finished
                    without its completion callback landing. Offered only for a
                    run the backend would actually accept; the backend decides
                    again, under a lock, when the button is pressed. */}
                {canRetryTraining(row.request, row.runs) && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      // Changed data may be half-changed, so it is prepared again
                      // rather than handed to the replacement as it is.
                      const changed = row.runs.find(waitingRunIsOutOfDate);
                      if (changed) {
                        setConfirmingReplace({ courseId: row.courseId, runId: changed.runId });
                      } else {
                        setConfirming(row);
                      }
                    }}
                    loading={retrying === row.courseId}
                    loadingLabel="Retrying…"
                    disabled={
                      preparing !== null || queueing !== null || retrying !== null
                    }
                    title="Retire this course's current run and queue a replacement against the data as it is prepared now."
                  >
                    Retry training
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* Courses that have never been asked for a model but qualify for one.
          Usually a professor requests from their Model page; this is the same
          request for a course an administrator is setting up. */}
      {candidates.length > 0 && (
        <ul className="admin-rows" aria-label="Courses without a model request">
          {candidates.map((candidate) => (
            <li key={candidate.courseId} className="admin-row admin-row--stacked">
              <div className="admin-row__main">
                <p className="admin-row__label">{candidate.name}</p>
                <p className="admin-row__value">
                  <code>{candidate.courseId}</code>
                </p>
                <p className="ui-text-xs ui-text-muted">
                  {candidate.approved} approved examples · no model · no request
                </p>
                {messages[candidate.courseId] && (
                  <p className="ui-text-xs ui-text-muted" role="status">
                    {messages[candidate.courseId]}
                  </p>
                )}
              </div>
              <div className="admin-row__actions">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => void requestModel(candidate)}
                  loading={requesting === candidate.courseId}
                  loadingLabel="Requesting…"
                  disabled={
                    requesting !== null ||
                    preparing !== null ||
                    queueing !== null ||
                    retrying !== null
                  }
                  title="Create this course's model request, as its professor would from the Model page."
                >
                  Request model
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={confirmingRetrain !== null}
        title="Train a new version for this course?"
        description={
          confirmingRetrain
            ? `${describeNewExamples(
                confirmingRetrain.approvedNow,
                lastTrainedExampleCount(confirmingRetrain.row.runs),
              )} The training data is prepared again first, so everything approved ` +
              'now is used. Every earlier run is kept, and the current model version ' +
              'stays registered and keeps serving until a new one is published. This ' +
              'uses GPU time on the cluster.'
            : undefined
        }
        confirmLabel="Prepare and queue new run"
        cancelLabel="Cancel"
        tone="default"
        busy={queueing !== null}
        onConfirm={() => {
          if (confirmingRetrain) {
            void trainNewVersion(confirmingRetrain.row);
          }
        }}
        onCancel={() => setConfirmingRetrain(null)}
      />

      <ReplaceWaitingRunDialog
        runId={confirmingReplace?.runId ?? null}
        busy={preparing !== null}
        onConfirm={() => {
          if (confirmingReplace) {
            void prepare(confirmingReplace.courseId, { replaceWaiting: true });
          }
        }}
        onCancel={() => setConfirmingReplace(null)}
      />

      {(() => {
        const target = confirming ? findRetryTargetRun(confirming.request, confirming.runs) : null;
        return (
          <ConfirmDialog
            open={confirming !== null}
            title="Retry training for this course?"
            description={
              target
                ? `Run ${target.runId} (${target.state}${
                    target.jobId ? `, job ${target.jobId}` : ''
                  }) is retired and kept in this course's history. A new run is ` +
                  'queued against the training data as it is prepared now — no ' +
                  'examples are re-exported and no split is recomputed. This cannot ' +
                  'be undone from this page.'
                : undefined
            }
            confirmLabel="Retry training"
            cancelLabel="Cancel"
            tone="danger"
            busy={retrying !== null}
            onConfirm={() => {
              if (confirming) {
                void retry(confirming);
              }
            }}
            onCancel={() => setConfirming(null)}
          />
        );
      })()}
    </section>
  );
}

export function AdminTrainingPage() {
  const { state: courses } = useCourses();
  // Bumped when a per-course split rewrites a request's preparation, so Model
  // requests re-reads it rather than offering the previous split.
  const [requestsRefreshKey, setRequestsRefreshKey] = useState(0);
  const refreshRequests = useCallback(
    () => setRequestsRefreshKey((current) => current + 1),
    [],
  );

  return (
    <div className="ui-stack ui-stack--loose">
      <PageHeader
        title="Training"
        eyebrow="Admin"
        description="Build a training dataset from approved examples, then split it into train and validation sets."
      />

      <Callout tone="info" title="What this page does, and where it stops">
        <strong>Create training dataset</strong> exports every approved example
        for a course and validates it. <strong>Prepare train/validation
        split</strong> then divides that dataset deterministically. Both write
        real files on the backend. <strong>Queue training</strong> then records a
        run against the course and stops — the browser submits nothing and holds
        nothing open. A run is picked up separately on the research cluster,
        where the existing scripts in <code>training/</code> still own
        submission, monitoring and promotion.
      </Callout>

      <OutstandingRequests refreshKey={requestsRefreshKey} />

      <section className="ui-stack">
        <SectionHeader title="Per-course datasets" divider />

        {courses.status === 'loading' && (
          <p className="ui-text-muted" role="status" aria-live="polite">
            Loading courses…
          </p>
        )}

        {courses.status === 'error' && (
          <Callout tone="danger" title="Could not read courses">
            {courses.message}
          </Callout>
        )}

        {courses.status === 'ready' && (
          <ul className="admin-rows" aria-label="Course datasets">
            {courses.courses.map(({ courseId, metadata }) => (
              <CourseTrainingRow
                key={courseId}
                courseId={courseId}
                name={formatCourseHeading(metadata.name, metadata.title)}
                onRequestPreparationUpdated={refreshRequests}
              />
            ))}
          </ul>
        )}
      </section>

      <TrainingJobs />
    </div>
  );
}
