import { useState } from 'react';
import type { AnswerSet, QuestionResult } from '../../lib/results';
import { tally, tallyReports } from '../../lib/results';
import { Answers } from '../ask/Answers';
import { APPROACHES, approachLabel } from '../compare/approaches';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';

const ratings = (count: number) => `${count} rating${count === 1 ? '' : 's'}`;

/** Every question that was rated. Opening one shows the answers students saw. */
export function QuestionResults({ results }: { results: QuestionResult[] }) {
  return (
    <ul className="asked" aria-label="Ratings by question">
      {results.map((result) => (
        <li key={result.question}>
          <Asked result={result} />
        </li>
      ))}
    </ul>
  );
}

function Asked({ result }: { result: QuestionResult }) {
  const [open, setOpen] = useState(false);
  const { question, preferred, reports, sets } = result;
  const reported = APPROACHES.filter(({ key }) => reports[key] > 0).map(({ label }) => label);
  return (
    <details className="more" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <Icon name="next" size={18} />
        <span>
          <b>{question}</b>
          <span>
            {ratings(result.ratings.length)}, {preferred.length === 1 ? 'preferred' : 'split between'}{' '}
            {preferred.map(approachLabel).join(' and ')}
            {reported.length > 0 && `. Not in the syllabus: ${reported.join(', ')}`}
          </span>
        </span>
      </summary>
      {open && (sets.length > 0 ? <Sets sets={sets} /> : <p className="more__body">The answers were not saved with these older ratings.</p>)}
    </details>
  );
}

/** The same question can be answered in other words another day, so the newest answers come first. */
function Sets({ sets }: { sets: AnswerSet[] }) {
  const [shown, setShown] = useState(1);
  return (
    <div className="asked__answers">
      {sets.slice(0, shown).map((set, index) => {
        const preferred = tally(set.ratings, 'preferredModel').counts;
        const accurate = tally(set.ratings, 'mostAccurate').counts;
        const reports = tallyReports(set.ratings).counts;
        return (
          <div key={index}>
            {sets.length > 1 && <p className="card__note">{ratings(set.ratings.length)} of these answers</p>}
            <Answers
              states={set.answers!}
              finished
              below={({ key }) => (
                <ul className="picked">
                  {preferred[key] > 0 && <li data-first="true">Preferred by {preferred[key]}</li>}
                  {accurate[key] > 0 && <li>Most accurate for {accurate[key]}</li>}
                  {reports[key] > 0 && <li>{reports[key]} said not in the syllabus</li>}
                </ul>
              )}
            />
          </div>
        );
      })}
      {shown < sets.length && (
        <Button variant="secondary" onClick={() => setShown(shown + 1)}>
          Show other answers to this question ({sets.length - shown})
        </Button>
      )}
    </div>
  );
}
