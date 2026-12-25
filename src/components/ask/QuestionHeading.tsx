import { useLayoutEffect, useRef } from 'react';
import { animate } from '../ui/motion';

/** Beyond this the question is set smaller, so the answers stay on the screen. */
const LONG = 90;

/**
 * The page's heading: an invitation at first, then the question that was asked.
 * A new question grows up out of the box it was typed in.
 */
export function QuestionHeading({ question }: { question: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const shown = useRef(question);

  useLayoutEffect(() => {
    if (question && shown.current !== question) {
      animate(
        ref.current,
        [
          { opacity: 0.3, transform: 'translate(24px, 90px) scale(0.66)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 650 },
      );
    }
    shown.current = question;
  }, [question]);

  return (
    <h1
      ref={ref}
      className={
        question.length > LONG ? 'ui-page-header__title is-long' : 'ui-page-header__title'
      }
    >
      {question || 'Ask anything about this course'}
    </h1>
  );
}
