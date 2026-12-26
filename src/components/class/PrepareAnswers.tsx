import { useState } from 'react';
import type { UseClassroomPreparationResult } from '../../hooks/useClassroomPreparation';
import {
  answersLine,
  choosableQuestions,
  nothingCached,
  suggestedQuestions,
  type PreparationQuestion,
  type PreparationStatus,
} from '../../lib/classroomPreparation';
import { professorCoursePath } from '../../lib/roleRoutes';
import { Button, LinkButton } from '../ui/Button';
import { ErrorState } from '../ui/ErrorState';
import { Icon } from '../ui/Icon';

const partlyCached = ({ answers }: PreparationQuestion) => Object.values(answers ?? {}).includes('ready');
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

/** Caching the four answers to chosen questions, so nobody waits for them in class. */
export function PrepareAnswers({ courseId, classroom }: { courseId: string; classroom: UseClassroomPreparationResult }) {
  const { state, retry } = classroom;
  return (
    <section className="card" aria-labelledby="prepare-title">
      <h2 id="prepare-title">Cache answers before class</h2>
      <p className="card__lead">
        Caching means the answers are written now and saved. When a student asks one of these questions, the saved
        answers show right away, so nobody waits.
      </p>
      {state.status === 'loading' && (
        <p className="card__lead" role="status">
          Checking the answers…
        </p>
      )}
      {state.status === 'unavailable' && (
        <ErrorState
          title="The cached answers could not be checked"
          message="Answers that were already cached still work."
          onRetry={retry}
        />
      )}
      {state.status === 'ready' && <Prepare courseId={courseId} status={state.preparation} {...classroom} />}
    </section>
  );
}

function Prepare({
  courseId,
  status,
  busy,
  saving,
  actionError,
  start,
  stop,
  prepare,
  saveSelection,
}: { courseId: string; status: PreparationStatus } & UseClassroomPreparationResult) {
  const [search, setSearch] = useState('');

  const { counts, running, stopping, questions } = status;
  const selected = questions.filter((question) => question.selected);
  // Ticked: chosen, with answers still to write. A cached one is never among them.
  const ticked = selected.filter((question) => !question.cached);
  const next = ticked.filter((question) => question.eligible).length;
  const suggested = suggestedQuestions(status);
  const found = choosableQuestions(status, search);
  const uncached = found.filter((question) => !question.cached);
  const cached = found.filter((question) => question.cached);

  const aside = cached.filter((question) => !question.selected).length;

  function choose(seedIds: string[], on: boolean) {
    const change = new Set(seedIds);
    saveSelection(
      questions.filter(({ seedId, selected: was }) => (change.has(seedId) ? on : was)).map(({ seedId }) => seedId),
    );
  }

  if (!running && selected.length === 0 && choosableQuestions(status).every((q) => q.reviewStatus !== 'approved')) {
    return (
      <>
        <p className="card__lead">Approve some questions first. Then their answers can be cached here.</p>
        <div className="card__actions">
          <LinkButton to={professorCoursePath(courseId, 'examples')}>Open Questions</LinkButton>
        </div>
      </>
    );
  }

  const done = counts.fullyPreparedQuestions;
  const left = counts.selectedQuestions - done;
  const lead = running
    ? status.waiting === 'quiet'
      ? 'Waiting while students are asking. It carries on by itself.'
      : 'You can close the page. It carries on by itself.'
    : `${status.state === 'stopped' ? 'Stopped. ' : ''}${
        done === 0
          ? `${nothingCached(status)}.`
          : `The answers to ${left > 0 ? `${done} of ` : ''}${plural(counts.selectedQuestions, 'question')} are cached.`
      }`;
  // The reasons that no press of the button can change; a notice below tells them.
  const blocked = ['disabled', 'gpu_mode', 'another_course'].includes(status.startBlockedReason ?? '');

  return (
    <>
      <p className="card__lead" role="status">
        {lead}
      </p>

      {(running || (counts.readyAnswers > 0 && left > 0)) && (
        <div className="meter-line">
          <progress value={counts.readyAnswers} max={counts.expectedAnswers || 1} aria-label="Answers cached" />
          <span>
            {counts.readyAnswers} of {counts.expectedAnswers} answers cached
          </span>
        </div>
      )}

      <div className="card__actions">
        {running ? (
          <Button onClick={stop} disabled={busy || stopping}>
            {stopping ? 'Stopping…' : 'Stop'}
          </Button>
        ) : next > 0 ? (
          <Button
            variant="primary"
            loading={busy && !saving}
            loadingLabel="Starting…"
            disabled={saving || !status.canStart}
            onClick={start}
          >
            Cache {plural(next, 'question')}
          </Button>
        ) : (
          suggested.length > 0 && (
            <Button
              variant="primary"
              loading={busy && !saving}
              loadingLabel="Starting…"
              disabled={saving || blocked}
              onClick={() => prepare([...selected, ...suggested].map(({ seedId }) => seedId))}
            >
              Cache the {suggested.length === 1 ? 'newest question' : `${suggested.length} newest questions`}
            </Button>
          )
        )}
      </div>

      <p className="problem" role="alert">
        {actionError}
      </p>
      {status.state === 'failed' && <p className="card__note">{status.message}</p>}
      {status.notices.map((notice) => (
        <p key={notice} className="card__note">
          {notice}
        </p>
      ))}

      <details className="more">
        <summary>
          <Icon name="next" size={16} />
          Choose questions yourself
        </summary>
        <div className="more__body">
          <input
            type="search"
            className="search search--full"
            aria-label="Search the questions"
            placeholder="Search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />

          <section aria-labelledby="uncached-title">
            <div className="pick-head">
              <h3 id="uncached-title">Not cached yet</h3>
              <span role="status">
                {ticked.length} selected{saving ? ', saving…' : ''}
              </span>
              <div>
                <Button
                  size="sm"
                  disabled={uncached.length === 0}
                  onClick={() => choose(uncached.filter(({ eligible }) => eligible).map(({ seedId }) => seedId), true)}
                >
                  {search.trim() ? `Select these ${uncached.length}` : `Select all ${uncached.length}`}
                </Button>
                <Button size="sm" onClick={() => choose(ticked.map(({ seedId }) => seedId), false)}>
                  Clear
                </Button>
              </div>
            </div>
            {running && <p className="card__note">Tick a question to add it. Untick one to skip it.</p>}
            {uncached.length > 0 ? (
              <ul className="ticks">
                {uncached.map((question) => (
                  <li key={question.seedId}>
                    <label className="tick">
                      <input
                        type="checkbox"
                        checked={question.selected}
                        // One that is no longer approved can only be taken out.
                        disabled={!question.eligible && !question.selected}
                        onChange={(event) => choose([question.seedId], event.target.checked)}
                      />
                      <span>
                        {question.question}
                        <small>
                          {question.selected && (!question.eligible || partlyCached(question))
                            ? answersLine(question)
                            : question.reviewStatus === 'approved'
                              ? 'Approved'
                              : 'Not approved yet'}
                        </small>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="card__note">{search.trim() ? 'No question matches.' : 'Every question is cached.'}</p>
            )}
          </section>

          {cached.length > 0 && (
            <section aria-labelledby="cached-title">
              <details className="more" open>
                <summary>
                  <Icon name="next" size={16} />
                  <h3 id="cached-title">Already cached</h3>
                  <span>
                    {plural(cached.length, 'question')}
                    {aside > 0 && `, ${aside} not used`}
                  </span>
                </summary>
                <ul className="ticks ticks--short">
                  {cached.map((question) => (
                    <li key={question.seedId} className="pick" data-off={question.selected ? undefined : true}>
                      <Icon name="success" size={20} />
                      <span id={`cached-${question.seedId}`}>
                        {question.question}
                        {!question.selected && <small>Saved, but not used</small>}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-describedby={`cached-${question.seedId}`}
                        onClick={() => choose([question.seedId], !question.selected)}
                      >
                        {question.selected ? 'Stop using' : 'Use again'}
                      </Button>
                    </li>
                  ))}
                </ul>
              </details>
            </section>
          )}
        </div>
      </details>
    </>
  );
}
