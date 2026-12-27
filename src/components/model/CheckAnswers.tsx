import { useLayoutEffect, useRef, useState } from 'react';
import { useAnswerCheck } from '../../hooks/useAnswerCheck';
import type { AnswerCheck, CheckedApproach } from '../../lib/answerCheck';
import { versionNumber } from '../../lib/courseTraining';
import { Button } from '../ui/Button';
import { FormField } from '../ui/FormField';
import { Icon } from '../ui/Icon';
import { Segmented } from '../ui/Segmented';

const APPROACHES: { id: CheckedApproach; label: string }[] = [
  { id: 'fineTuned', label: 'Fine-Tuned' },
  { id: 'fineTunedRag', label: 'Fine-Tuned + RAG' },
];

const sameQuestion = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * The new version's answers beside those of the version the class has, to
 * look at before giving it to them. It never stands in the way of doing that.
 */
export function CheckAnswers({ courseId, approved }: { courseId: string; approved: string[] }) {
  const { check, unreachable, tryAgain, save } = useAnswerCheck(courseId);
  const [approach, setApproach] = useState<CheckedApproach>('fineTuned');
  const [changing, setChanging] = useState(false);

  const again = (
    <Button variant="secondary" onClick={() => void tryAgain()}>
      Try again
    </Button>
  );
  if (!check) {
    return unreachable ? (
      <div className="check">
        <p role="status">The answers could not be loaded. You can still give this version to the class.</p>
        {again}
      </div>
    ) : (
      <p role="status">Loading the answers…</p>
    );
  }
  if (!check.new) {
    return null;
  }

  const sides = (['current', 'new'] as const).filter((side) => check[side]);
  const known = new Set(approved.map(sameQuestion));
  const isKnown = (question: string) => known.has(sameQuestion(question));

  return (
    <div className="check" data-single={sides.length === 1 || undefined}>
      <p role="status">{unreachable ? 'The page lost touch with the class server.' : progress(check)}</p>
      {(unreachable || check.state === 'failed') && again}

      {changing ? (
        <Questions
          check={check}
          isKnown={isKnown}
          onSave={async (questions) => {
            await save(questions);
            setChanging(false);
          }}
          onCancel={() => setChanging(false)}
        />
      ) : (
        <>
          <Segmented label="Which answers" value={approach} onChange={setApproach} options={APPROACHES} />
          <div className="check__heads" aria-hidden="true">
            {sides.map((side) => (
              <p key={side}>
                <b>Version {versionNumber(check[side]!)}</b> {side === 'new' ? 'New' : 'In class now'}
              </p>
            ))}
          </div>
          {check.questions.map(({ question, answers }) => (
            <Pair
              key={`${approach} ${question}`}
              question={question}
              known={isKnown(question)}
              making={check.state === 'running' || check.state === 'idle'}
              answers={sides.map((side) => ({
                version: `Version ${versionNumber(check[side]!)}`,
                text: answers[approach][side],
              }))}
            />
          ))}
          <Button variant="secondary" onClick={() => setChanging(true)}>
            Change the questions
          </Button>
        </>
      )}
    </div>
  );
}

function progress(check: AnswerCheck): string {
  if (check.state === 'ready') {
    return check.current
      ? 'Both versions answered the same questions. The class sees none of this.'
      : 'The class sees none of this.';
  }
  if (check.state === 'failed') {
    return check.problem === 'gpu_mode'
      ? 'The answers cannot be made while GPU mode is on.'
      : 'Some of the answers could not be made.';
  }
  const count = `${check.ready} of ${check.total} answers are ready.`;
  return check.waiting
    ? `${count} Waiting until the class is quiet, because students go first.`
    : `${count} This takes a few minutes, and you can close the page.`;
}

const EASY = 'This is one of the approved questions, so it is an easy test.';

function Pair({
  question,
  known,
  making,
  answers,
}: {
  question: string;
  known: boolean;
  making: boolean;
  answers: { version: string; text: string | null }[];
}) {
  const pairRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const texts = answers.map(({ text }) => text).join('\n');

  useLayoutEffect(() => {
    const pair = pairRef.current;
    if (!pair || open) return undefined;
    const measure = () =>
      setCut([...pair.querySelectorAll('p')].some((text) => text.scrollHeight > text.clientHeight + 1));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(measure);
    watch.observe(pair);
    return () => watch.disconnect();
  }, [texts, open]);

  return (
    <section data-open={open || undefined}>
      <h4>{question}</h4>
      {known && <p className="check__known">{EASY}</p>}
      <div className="check__pair" ref={pairRef}>
        {answers.map(({ version, text }) => (
          <div key={version}>
            <span className="ui-visually-hidden">{version}: </span>
            {text !== null ? (
              <p>{text}</p>
            ) : making ? (
              <div className="check__waiting">
                <span className="ui-visually-hidden">not answered yet</span>
                <i />
                <i />
                <i />
              </div>
            ) : (
              <p className="check__none">No answer</p>
            )}
          </div>
        ))}
      </div>
      {(cut || open) && (
        <button type="button" className="check__more" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="next" size={16} />
          {open ? 'Show less' : 'Show all of it'}
        </button>
      )}
    </section>
  );
}

function Questions({
  check,
  isKnown,
  onSave,
  onCancel,
}: {
  check: AnswerCheck;
  isKnown: (question: string) => boolean;
  onSave: (questions: string[]) => Promise<void>;
  onCancel: () => void;
}) {
  const [values, setValues] = useState(() =>
    Array.from({ length: check.maxQuestions }, (_, index) => check.questions[index]?.question ?? ''),
  );
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const questions = values.map((value) => value.trim()).filter(Boolean);
    if (questions.length === 0) {
      setProblem('Keep at least one question.');
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      await onSave(questions);
    } catch {
      setProblem('The questions could not be saved. Try again in a moment.');
      setSaving(false);
    }
  }

  return (
    <form className="check__form" onSubmit={(event) => void submit(event)} noValidate>
      <p>Every new version of this course gets these. Leave a line empty to ask fewer.</p>
      {values.map((value, index) => (
        <FormField
          key={index}
          label={`Question ${index + 1}`}
          hint={value.trim() && isKnown(value) ? EASY : undefined}
        >
          {({ id, describedBy }) => (
            <input
              id={id}
              type="text"
              maxLength={300}
              aria-describedby={describedBy}
              value={value}
              onChange={(event) => setValues(values.map((old, at) => (at === index ? event.target.value : old)))}
            />
          )}
        </FormField>
      ))}
      <div className="next__actions">
        <Button type="submit" variant="primary" loading={saving}>
          Save and ask them
        </Button>
        <Button variant="secondary" disabled={saving} onClick={onCancel}>
          Not now
        </Button>
      </div>
      <p className="version__problem" role="alert">
        {problem}
      </p>
    </form>
  );
}
