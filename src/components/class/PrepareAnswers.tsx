import { useState } from 'react';
import type { UseClassroomPreparationResult } from '../../hooks/useClassroomPreparation';
import {
  answersLine,
  choosableQuestions,
  suggestedQuestions,
  type PreparationStatus,
} from '../../lib/classroomPreparation';
import { professorCoursePath } from '../../lib/roleRoutes';
import { Button, LinkButton } from '../ui/Button';
import { ErrorState } from '../ui/ErrorState';
import { Icon } from '../ui/Icon';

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
  // Once somebody changes a tick, the choice is theirs: nothing is suggested over it.
  const [chosenByHand, setChosenByHand] = useState(false);
  const [search, setSearch] = useState('');

  const { counts, running, stopping, questions } = status;
  const chosen = questions.filter((question) => question.selected);
  const suggested = suggestedQuestions(status);
  const suggesting = chosen.length === 0 && !chosenByHand;
  const ticked = new Set((suggesting ? suggested : chosen).map((question) => question.seedId));
  const shown = choosableQuestions(status, search);
  const tickable = shown.filter((question) => question.eligible);

  function choose(change: (next: Set<string>) => void) {
    const next = new Set(ticked);
    change(next);
    setChosenByHand(true);
    saveSelection(questions.filter(({ seedId }) => next.has(seedId)).map(({ seedId }) => seedId));
  }

  if (!running && ticked.size === 0 && !chosenByHand) {
    return (
      <>
        <p className="card__lead">Approve some questions first. Then their answers can be cached here.</p>
        <div className="card__actions">
          <LinkButton to={professorCoursePath(courseId, 'examples')}>Open Questions</LinkButton>
        </div>
      </>
    );
  }

  const left = counts.selectedQuestions - counts.fullyPreparedQuestions;
  const lead = running
    ? status.waiting === 'quiet'
      ? 'Waiting while students are asking. It carries on by itself.'
      : 'You can close the page. It carries on by itself.'
    : suggesting
      ? `The ${ticked.size === 1 ? 'newest approved question is' : `${ticked.size} newest approved questions are`} chosen for you.`
      : chosen.length === 0
        ? 'No questions are chosen.'
        : left <= 0
          ? `The answers to ${plural(counts.selectedQuestions, 'question')} are cached.`
          : `The answers to ${counts.fullyPreparedQuestions} of ${plural(counts.selectedQuestions, 'question')} are cached.`;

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
        ) : (
          <>
            {suggesting && (
              <Button
                variant="primary"
                loading={busy}
                loadingLabel="Starting…"
                disabled={!status.enabled}
                onClick={() => prepare([...ticked])}
              >
                Cache {plural(ticked.size, 'question')}
              </Button>
            )}
            {!suggesting && status.canStart && (
              <Button variant="primary" loading={busy && !saving} loadingLabel="Starting…" disabled={saving} onClick={start}>
                {counts.readyAnswers > 0 ? 'Cache the rest' : `Cache ${plural(chosen.length, 'question')}`}
              </Button>
            )}
            {!suggesting && chosen.length > 0 && suggested.length > 0 && !chosenByHand && (
              <Button disabled={busy} onClick={() => prepare([...ticked, ...suggested.map((question) => question.seedId)])}>
                Cache {suggested.length === 1 ? 'the newest approved question' : `the ${suggested.length} newest approved questions`} too
              </Button>
            )}
          </>
        )}
      </div>

      <p className="problem" role="alert">
        {actionError}
      </p>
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
          <label className="tick tick--all">
            <input
              type="checkbox"
              checked={tickable.length > 0 && tickable.every(({ seedId }) => ticked.has(seedId))}
              disabled={tickable.length === 0}
              onChange={(event) =>
                choose((next) =>
                  event.target.checked
                    ? tickable.forEach(({ seedId }) => next.add(seedId))
                    : shown.forEach(({ seedId }) => next.delete(seedId)),
                )
              }
            />
            <span>
              {search.trim() ? `All ${shown.length} found` : `All ${shown.length}`}
              <small role="status">
                {plural(ticked.size, 'question')} chosen{saving ? ', saving…' : ''}
              </small>
            </span>
          </label>
          <ul className="ticks">
            {shown.map((question) => (
              <li key={question.seedId}>
                <label className="tick">
                  <input
                    type="checkbox"
                    checked={ticked.has(question.seedId)}
                    // One that is no longer approved can only be taken out.
                    disabled={!question.eligible && !question.selected}
                    onChange={(event) =>
                      choose((next) =>
                        event.target.checked ? next.add(question.seedId) : next.delete(question.seedId),
                      )
                    }
                  />
                  <span>
                    {question.question}
                    <small>
                      {question.selected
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
          {shown.length === 0 && <p>No question matches.</p>}
        </div>
      </details>
    </>
  );
}
