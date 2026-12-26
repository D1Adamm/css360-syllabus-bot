import { useState } from 'react';
import { CourseTeachers } from '../../components/settings/CourseTeachers';
import { SyllabusSettings } from '../../components/settings/SyllabusSettings';
import { ErrorState } from '../../components/ui/ErrorState';
import { useCourseId } from '../../context/CourseContext';
import { useSession } from '../../context/SessionContext';
import { isAdmin } from '../../context/session';
import { useCourseMetadata } from '../../hooks/useCourseMetadata';
import { syllabusLine } from '../../lib/courseHome';

/** What rarely changes about a course: its syllabus, and who teaches it. */
export function SettingsPage() {
  const courseId = useCourseId();
  const { session } = useSession();
  const { state, metadata: fresh, retry } = useCourseMetadata(courseId);
  // Reading the course again after an upload must not blank the page: the
  // message about the upload is on it.
  const [metadata, setMetadata] = useState(fresh);
  if (fresh && fresh !== metadata) {
    setMetadata(fresh);
  }

  if (!metadata) {
    return state.status === 'loading' ? (
      <p className="ui-text-muted" role="status" data-loading>
        Loading the settings…
      </p>
    ) : (
      <ErrorState
        title="The settings could not be loaded"
        message="Nothing in the course has changed. Try again in a moment."
        onRetry={retry}
      />
    );
  }

  return (
    <div>
      <h1 className="ui-page-header__title">{syllabusLine(metadata.syllabusStatus, metadata.syllabusFileName)}</h1>
      <div className="cards">
        <SyllabusSettings
          courseId={courseId}
          hasSyllabus={['indexed', 'ready'].includes(metadata.syllabusStatus)}
          onUploaded={retry}
        />
        {isAdmin(session) && <CourseTeachers courseId={courseId} />}
      </div>
      {isAdmin(session) && <p className="page-foot">Course id: {courseId}</p>}
    </div>
  );
}
