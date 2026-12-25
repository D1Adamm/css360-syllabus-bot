import { ProblemPage } from './ProblemPage';

/**
 * Shown when a course address contains an id this application cannot use.
 * What an id looks like is not something the reader can fix, so it is not explained.
 */
export function InvalidCoursePage() {
  return <ProblemPage title="This course was not found" message="The link may be mistyped, or the course was removed." />;
}
