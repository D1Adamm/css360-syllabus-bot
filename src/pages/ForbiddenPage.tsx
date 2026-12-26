import { ProblemPage } from '../components/ProblemPage';
import { useSession } from '../context/SessionContext';
import { isStaff } from '../context/session';
import { joinPath } from '../lib/roleRoutes';

/** Known here, but not allowed on that page. It never says what is behind it. */
export function ForbiddenPage() {
  const { session } = useSession();
  return isStaff(session) ? (
    <ProblemPage
      title="You cannot open that page"
      message="You see the courses you teach. If one is missing, ask an administrator to add you to it."
    />
  ) : (
    <ProblemPage
      title="You have not joined that course"
      message="Each class code opens one course. Enter the code your instructor shared for this one."
      to={joinPath()}
      action="Enter a class code"
    />
  );
}
