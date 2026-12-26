import { useEffect, useRef, useState } from 'react';
import { SyllabusDropzone } from '../upload/SyllabusDropzone';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { FormOutcome } from '../ui/FormOutcome';
import { Icon } from '../ui/Icon';
import { ApiError, courseSyllabusFileUrl, fetchCourseSyllabusText, hasCourseSyllabusFile, uploadCourseSyllabus } from '../../lib/api';
import { toUserMessage } from '../../lib/errorMessages';
import { validateSyllabusFile } from '../../lib/syllabusFile';

/**
 * The course's syllabus file: open it, or put a new one in its place.
 *
 * The server writes nothing until the new file has been read to the end, so a
 * failed replacement leaves the current syllabus in use, and the message says
 * so. The chosen file stays chosen, to try again with one press.
 */
export function SyllabusSettings({
  courseId,
  hasSyllabus,
  onUploaded,
}: {
  courseId: string;
  /** Students and the assistant have a working syllabus. */
  hasSyllabus: boolean;
  onUploaded: () => void;
}) {
  const pickRef = useRef<HTMLInputElement>(null);
  const [stored, setStored] = useState<boolean | null>(null);
  const [checked, setChecked] = useState(false);
  const [version, setVersion] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    void hasCourseSyllabusFile(courseId).then((available) => {
      if (!gone) {
        setStored(available);
        setChecked(true);
      }
    });
    return () => {
      gone = true;
    };
  }, [courseId, version]);

  function choose(next: File | null) {
    setFile(next);
    setDone(null);
    const wrong = next ? validateSyllabusFile(next) : undefined;
    setProblem(wrong ?? null);
    if (next && !wrong && hasSyllabus) {
      setAsking(true);
    }
  }

  async function upload() {
    const wrong = validateSyllabusFile(file);
    if (wrong || !file) {
      setProblem(wrong ?? null);
      return;
    }
    setAsking(false);
    setBusy(true);
    setProblem(null);
    try {
      const { replaced } = await uploadCourseSyllabus(courseId, file);
      setFile(null);
      setDone(replaced ? 'The new syllabus is in use.' : 'The syllabus is in use.');
      setVersion((now) => now + 1);
      onUploaded();
    } catch (error) {
      const { message } = toUserMessage(error, { audience: 'professor', context: 'syllabus-upload' });
      setProblem(hasSyllabus ? `${message} The current syllabus is still in use.` : message);
    }
    setBusy(false);
  }

  const url = courseSyllabusFileUrl(courseId);

  return (
    <section className="card" aria-labelledby="syllabus-title">
      <h2 id="syllabus-title">Syllabus</h2>
      {hasSyllabus ? (
        <>
          <p className="card__lead">
            {stored === false
              ? 'The original file was not kept for this course. The text below is what the answers use.'
              : 'Every answer that reads the syllabus uses this file.'}
          </p>
          <div className="card__actions" data-loading={checked ? undefined : true}>
            {stored && url && (
              <a className="ui-button ui-button--secondary ui-button--md" href={url} target="_blank" rel="noopener noreferrer">
                <Icon name="syllabus" size={16} />
                <span className="ui-button__label">Open syllabus file</span>
              </a>
            )}
            <input
              ref={pickRef}
              type="file"
              accept=".pdf,.txt"
              hidden
              aria-label="New syllabus file"
              onChange={(event) => {
                choose(event.target.files?.[0] ?? null);
                // Choosing the same file again has to count as choosing.
                event.target.value = '';
              }}
            />
            <Button iconLeft="upload" loading={busy} loadingLabel="Reading the new syllabus…" onClick={() => pickRef.current?.click()}>
              Replace syllabus
            </Button>
            {problem && file && !validateSyllabusFile(file) && !busy && (
              <Button variant="ghost" onClick={() => void upload()}>
                Try {file.name} again
              </Button>
            )}
          </div>
        </>
      ) : (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void upload();
          }}
        >
          <SyllabusDropzone file={file} onSelect={choose} disabled={busy} />
          <div className="card__actions">
            <Button type="submit" variant="primary" loading={busy} loadingLabel="Reading the syllabus…">
              Upload syllabus
            </Button>
          </div>
        </form>
      )}
      <FormOutcome busy={busy}>
        {problem ? (
          <p className="problem" role="alert">
            {problem}
          </p>
        ) : done ? (
          <p className="good" role="status">
            <Icon name="success" size={18} />
            {done}
          </p>
        ) : null}
      </FormOutcome>
      <SyllabusText key={version} courseId={courseId} />

      <ConfirmDialog
        open={asking}
        title={`Replace the syllabus with ${file?.name ?? 'this file'}?`}
        description="Students get answers from the new one as soon as it has been read. Answers cached before class have to be cached again."
        confirmLabel="Replace syllabus"
        onCancel={() => {
          setAsking(false);
          setFile(null);
        }}
        onConfirm={() => void upload()}
      />
    </section>
  );
}

type TextState = { text: string } | 'idle' | 'loading' | 'missing' | 'error';

/** The text the answers are made from, word for word. Read only when opened. */
function SyllabusText({ courseId }: { courseId: string }) {
  const [state, setState] = useState<TextState>('idle');
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  async function load() {
    setState('loading');
    const next = await fetchCourseSyllabusText(courseId).then(
      ({ text }): TextState => ({ text }),
      (error: unknown): TextState => (error instanceof ApiError && error.status === 404 ? 'missing' : 'error'),
    );
    if (shown.current) {
      setState(next);
    }
  }

  return (
    <details
      className="more"
      onToggle={(event) => {
        if (event.currentTarget.open && (state === 'idle' || state === 'error')) {
          void load();
        }
      }}
    >
      <summary>
        <Icon name="next" size={16} />
        Text the assistant reads
      </summary>
      <div className="more__body">
        {(state === 'idle' || state === 'loading') && <p role="status">Loading the text…</p>}
        {state === 'missing' && <p>There is no text yet. It appears once a syllabus has been read.</p>}
        {state === 'error' && (
          <p role="alert">
            The text could not be loaded.{' '}
            <Button size="sm" onClick={() => void load()}>
              Try again
            </Button>
          </p>
        )}
        {typeof state === 'object' && (
          <pre className="plain-text" tabIndex={0} aria-label="Text the assistant reads">
            {state.text}
          </pre>
        )}
      </div>
    </details>
  );
}
