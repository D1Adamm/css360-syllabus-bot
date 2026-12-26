import type { Counts } from '../../lib/results';
import { leaders } from '../../lib/results';
import { APPROACHES } from '../compare/approaches';

/**
 * One thing students were asked, as four bars out of everybody who answered.
 * The names stay in the same order on every chart, and the longest is dark.
 */
export function ResultBars({ title, note, counts, of }: { title: string; note?: string; counts: Counts; of: number }) {
  const first = leaders(counts);
  return (
    <section className="card">
      <h2>{title}</h2>
      {note && <p className="card__note">{note}</p>}
      <ul className="bars">
        {APPROACHES.map(({ key, label }) => {
          const share = of > 0 ? Math.round((counts[key] / of) * 100) : 0;
          return (
            <li key={key} title={`${label}: ${counts[key]} of ${of}, ${share}%`}>
              <span>{label}</span>
              <span className="bars__track" aria-hidden="true">
                <i data-first={first.includes(key)} style={{ width: `${share}%` }} />
              </span>
              <span className="bars__count">
                {counts[key]}
                <span className="ui-visually-hidden"> of {of}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
