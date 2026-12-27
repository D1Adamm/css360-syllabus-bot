/**
 * Which ready questions are closest to one a student typed.
 *
 * Only ever used to offer a question, never to answer one with another's
 * answer: "Homework 2" and "Homework 3" share almost every word. It counts
 * shared words, on the student's own device, so it costs the class server
 * nothing at the moment it is busiest.
 */

const COMMON = new Set(
  (
    'a an and any are as at be by can class could course do does for from get happen has have how i if in is it ' +
    'me my of on or our should so that the their there they this to us was we what when where which who why will ' +
    'with would you your'
  ).split(' '),
);

/** Different words students use for one thing. */
const SAME: Record<string, string> = {
  assignment: 'homework',
  hw: 'homework',
  prof: 'instructor',
  professor: 'instructor',
  teacher: 'instructor',
  exam: 'test',
  midterm: 'test',
  book: 'textbook',
  chatgpt: 'ai',
  tardy: 'late',
  group: 'team',
  teammate: 'team',
  points: 'grade',
  graded: 'grade',
  grading: 'grade',
  sick: 'absent',
  miss: 'absent',
  attendance: 'absent',
};

function words(question: string): Set<string> {
  const found = question.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return new Set(
    found
      .filter((word) => !COMMON.has(word))
      .map((word) => (word.length > 3 ? word.replace(/s$/, '') : word))
      .map((word) => SAME[word] ?? word),
  );
}

/** The ready questions that share a word with `asked`, closest first. */
export function closeQuestions(asked: string, ready: string[], limit = 3): string[] {
  const wanted = words(asked);
  return ready
    .map((question) => {
      const has = words(question);
      const shared = [...wanted].filter((word) => has.has(word)).length;
      return { question, score: shared / Math.sqrt(Math.max(1, wanted.size * has.size)) };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ question }) => question);
}
