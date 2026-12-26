import { useMemo, useState } from 'react';
import { approachLabel } from '../../components/compare/approaches';
import { QuestionResults } from '../../components/results/QuestionResults';
import { ResultBars } from '../../components/results/ResultBars';
import { Button, LinkButton } from '../../components/ui/Button';
import { ErrorState } from '../../components/ui/ErrorState';
import { LongPart } from '../../components/ui/LongPart';
import { Segmented } from '../../components/ui/Segmented';
import { useCourseId } from '../../context/CourseContext';
import { useCourseMetadata } from '../../hooks/useCourseMetadata';
import { useResults } from '../../hooks/useResults';
import { formatCourseCode } from '../../lib/courseLabels';
import { versionNumber } from '../../lib/courseTraining';
import {
  byQuestion,
  byVersion,
  questionOf,
  ratingsAsSpreadsheet,
  resultsHeadline,
  tally,
  tallyReports,
  withComments,
} from '../../lib/results';
import { professorCoursePath } from '../../lib/roleRoutes';
import { downloadFile } from '../../utils/exportData';

const COMMENTS = 5;
const count = (number: number, one: string) => `${number} ${one}${number === 1 ? '' : 's'}`;

/** What students thought of the answers, for one version of the course model at a time. */
export function ProfessorResultsPage() {
  const courseId = useCourseId();
  const { metadata } = useCourseMetadata(courseId);
  const { state, retry } = useResults(courseId);
  const [picked, setPicked] = useState<string | null>(null);

  const all = state.status === 'ready' ? state.ratings : null;
  const groups = useMemo(() => byVersion(all ?? []), [all]);
  const inUse = state.status === 'ready' ? state.inUse : null;
  const group =
    groups.find(({ label }) => label === picked) ?? groups.find(({ version }) => version === inUse) ?? groups[0];
  const ratings = group?.ratings;
  const questions = useMemo(() => byQuestion(ratings ?? []), [ratings]);

  if (state.status === 'loading') {
    return (
      <p className="ui-text-muted" role="status" data-loading>
        Loading results…
      </p>
    );
  }
  if (state.status === 'error') {
    return (
      <ErrorState
        title="The results could not be loaded"
        message="Every rating is still saved. Try again in a moment."
        onRetry={retry}
      />
    );
  }
  if (!group || !ratings) {
    return (
      <div className="page-narrow">
        <h1 className="ui-page-header__title">No ratings yet</h1>
        <p className="lead">Results appear here once students have compared answers and rated them.</p>
        <p className="page-action">
          <LinkButton variant="primary" size="lg" to={professorCoursePath(courseId, 'invite')}>
            Show the class code
          </LinkButton>
        </p>
      </div>
    );
  }

  const preferred = tally(ratings, 'preferredModel');
  const accurate = tally(ratings, 'mostAccurate');
  const reports = tallyReports(ratings);
  const closest = tally(ratings, 'bestGrounded');
  const reported = Object.values(reports.counts).reduce((sum, one) => sum + one, 0);
  const comments = withComments(ratings);

  function download() {
    const course = formatCourseCode(metadata?.name) || courseId;
    downloadFile(ratingsAsSpreadsheet(all!), `${course} ratings.csv`, 'text/csv;charset=utf-8');
  }

  return (
    <div>
      <div className="page-top">
        <h1 className="ui-page-header__title">{resultsHeadline(ratings)}</h1>
        <Button variant="secondary" iconLeft="download" onClick={download}>
          Download as spreadsheet
        </Button>
      </div>
      <p className="lead">
        {count(ratings.length, 'rating')} of {count(questions.length, 'question')}
        {group.version && `, with version ${versionNumber(group.version)} of the course model`}
      </p>

      {groups.length > 1 && (
        <div className="versions-pick">
          <Segmented
            label="Which version of the course model"
            options={groups.map(({ label, ratings: list }) => ({ id: label, label: `${label} (${list.length})` }))}
            value={group.label}
            onChange={setPicked}
          />
        </div>
      )}
      {inUse && !groups.some(({ version }) => version === inUse) && (
        <p className="page-foot">Nobody has rated version {versionNumber(inUse)} yet, the one the class has now.</p>
      )}
      {group.version === null && (groups.length > 1 || inUse) && (
        <p className="page-foot">These ratings do not say which version of the course model they are about.</p>
      )}

      <div className="cards cards--charts">
        <ResultBars title="Prefer overall" {...preferred} />
        <ResultBars title="Most accurate" {...accurate} />
        {reported > 0 && <ResultBars title="Says something not in the syllabus" {...reports} />}
        {closest.of > 0 && (
          <ResultBars
            title="Closest to the syllabus"
            note={closest.of < ratings.length ? `Asked in ${count(closest.of, 'older rating')} only.` : undefined}
            {...closest}
          />
        )}
      </div>

      <h2 className="part-title">Questions students asked</h2>
      <QuestionResults key={group.label} results={questions} />

      {comments.length > 0 && (
        <LongPart
          key={`comments ${group.label}`}
          title="What students wrote"
          more={comments.length > COMMENTS ? `Show all ${comments.length} comments` : undefined}
        >
          {(every) => (
            <ul className="comments">
              {comments.slice(0, every ? undefined : COMMENTS).map((rating) => (
                <li key={rating.id}>
                  <blockquote>{rating.comment}</blockquote>
                  <p>
                    About “{questionOf(rating)}”, preferred {approachLabel(rating.preferredModel)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </LongPart>
      )}
    </div>
  );
}
