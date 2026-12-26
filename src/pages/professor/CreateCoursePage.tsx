import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { SyllabusDropzone } from '../../components/upload/SyllabusDropzone';
import { Button, LinkButton } from '../../components/ui/Button';
import { FormField } from '../../components/ui/FormField';
import { FormOutcome } from '../../components/ui/FormOutcome';
import { useSession } from '../../context/SessionContext';
import { uploadCourseSyllabus } from '../../lib/api';
import { createCourse } from '../../lib/createCourse';
import { toUserMessage } from '../../lib/errorMessages';
import { professorCourseHomePath } from '../../lib/roleRoutes';
import { validateSyllabusFile } from '../../lib/syllabusFile';

interface FormValues {
  name: string;
  title: string;
  term: string;
  instructorName: string;
  syllabusFile: File | null;
}

interface FormErrors {
  name?: string;
  title?: string;
  term?: string;
  syllabusFile?: string;
}

const INITIAL_VALUES: FormValues = {
  name: '',
  title: '',
  term: '',
  instructorName: '',
  syllabusFile: null,
};

function validate(values: FormValues): FormErrors {
  const errors: FormErrors = {};

  if (!values.name.trim()) {
    errors.name = 'Type the course code, for example CSS 430.';
  }
  if (!values.title.trim()) {
    errors.title = 'Type the title of the course.';
  }
  if (!values.term.trim()) {
    errors.term = 'Type the term, for example Spring 2027.';
  }
  const syllabusError = validateSyllabusFile(values.syllabusFile);
  if (syllabusError) {
    errors.syllabusFile = syllabusError;
  }

  return errors;
}

/** A course needs a name and a syllabus. Everything else follows by itself. */
export function CreateCoursePage() {
  const navigate = useNavigate();
  const { refresh: refreshSession } = useSession();
  const [values, setValues] = useState<FormValues>(INITIAL_VALUES);
  const [errors, setErrors] = useState<FormErrors>({});
  /** What is happening right now, in words, or null. */
  const [progress, setProgress] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Set once the course exists. From then on a submit only retries the
  // syllabus upload into it: a failed upload must never lead to a duplicate.
  const [createdCourseId, setCreatedCourseId] = useState<string | null>(null);

  const saving = progress !== null;
  const locked = saving || createdCourseId !== null;

  function updateField<K extends keyof FormValues>(field: K, value: FormValues[K]) {
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    setSaveError(null);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const nextErrors = validate(values);
    setErrors(nextErrors);
    setSaveError(null);

    if (Object.keys(nextErrors).length > 0 || !values.syllabusFile) {
      return;
    }

    const syllabusFile = values.syllabusFile;
    let courseId = createdCourseId;

    try {
      if (!courseId) {
        setProgress('Creating the course…');
        const created = await createCourse({
          name: values.name,
          title: values.title,
          term: values.term,
          instructorName: values.instructorName,
        });
        courseId = created.courseId;
        setCreatedCourseId(courseId);
        // The backend made this professor the course's instructor in the same
        // transaction. The cached session predates that membership, and the
        // course routes' guard reads it, so ask again before navigating there.
        await refreshSession();
      }

      // The upload records the syllabus state on the course itself, success
      // or failure, so there is nothing left for this page to write.
      setProgress('Reading the syllabus…');
      await uploadCourseSyllabus(courseId, syllabusFile);

      navigate(professorCourseHomePath(courseId));
    } catch (caughtError) {
      // Upload failures often carry a usable validation message; anything else
      // becomes role-appropriate copy rather than raw infrastructure text.
      setSaveError(
        toUserMessage(caughtError, {
          audience: 'professor',
          context: courseId ? 'syllabus-upload' : 'course-create',
        }).message,
      );
      setProgress(null);
    }
  }

  return (
    <div className="page-narrow">
      <h1 className="ui-page-header__title">
        {createdCourseId ? 'The course is there, but its syllabus is not' : 'Create a course'}
      </h1>
      <p className="lead">
        {createdCourseId
          ? 'Try the file again here, or open the course and add it later in Settings.'
          : 'The first questions are written from the syllabus for you.'}
      </p>

      <form className="card form" onSubmit={handleSubmit} noValidate>
        <div className="form__pair">
          <FormField label="Course code" error={errors.name}>
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                value={values.name}
                onChange={(event) => updateField('name', event.target.value)}
                placeholder="CSS 430"
                aria-invalid={invalid}
                aria-describedby={describedBy}
                disabled={locked}
                maxLength={80}
              />
            )}
          </FormField>
          <FormField label="Term" error={errors.term}>
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                value={values.term}
                onChange={(event) => updateField('term', event.target.value)}
                placeholder="Spring 2027"
                aria-invalid={invalid}
                aria-describedby={describedBy}
                disabled={locked}
                maxLength={80}
              />
            )}
          </FormField>
        </div>
        <FormField label="Course title" error={errors.title}>
          {({ id, describedBy, invalid }) => (
            <input
              id={id}
              value={values.title}
              onChange={(event) => updateField('title', event.target.value)}
              placeholder="Operating Systems"
              aria-invalid={invalid}
              aria-describedby={describedBy}
              disabled={locked}
              maxLength={160}
            />
          )}
        </FormField>
        <FormField label="Instructor name" optional>
          {({ id }) => (
            <input
              id={id}
              value={values.instructorName}
              onChange={(event) => updateField('instructorName', event.target.value)}
              disabled={locked}
              maxLength={120}
            />
          )}
        </FormField>

        <SyllabusDropzone
          file={values.syllabusFile}
          onSelect={(file) => {
            updateField('syllabusFile', file);
            if (file) {
              setErrors((current) => ({ ...current, syllabusFile: validateSyllabusFile(file) }));
            }
          }}
          disabled={saving}
          error={errors.syllabusFile}
        />

        <FormOutcome busy={saving}>
          {saveError && (
            <p className="problem" role="alert">
              {saveError}
            </p>
          )}
        </FormOutcome>
        <div className="card__actions">
          <Button type="submit" variant="primary" size="lg" loading={saving} loadingLabel={progress ?? ''}>
            {createdCourseId ? 'Upload the syllabus again' : 'Create course'}
          </Button>
          {createdCourseId && !saving && (
            <LinkButton size="lg" to={professorCourseHomePath(createdCourseId)}>
              Open the course
            </LinkButton>
          )}
        </div>
        <p className="ui-visually-hidden" role="status">
          {progress}
        </p>
      </form>
    </div>
  );
}
