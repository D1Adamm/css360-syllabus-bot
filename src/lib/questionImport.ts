/**
 * Reading a file of questions and answers someone made elsewhere.
 *
 * The backend takes a JSON list. People have spreadsheets, so a spreadsheet
 * saved as CSV is turned into that list here, and every rule about what a
 * question may be stays with the backend.
 */

/** Rows of a CSV file. Quoted cells may hold commas, line breaks and "" for a quote. */
export function parseCsv(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, '');
  // A spreadsheet saved where the comma is the decimal mark uses ; and one
  // copied out of a sheet uses tabs.
  const firstLine = source.slice(0, source.search(/[\r\n]|$/));
  const mark = ['\t', ';', ','].reduce((best, one) =>
    firstLine.split(one).length > firstLine.split(best).length ? one : best,
  );
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at];
    if (quoted) {
      if (char === '"' && source[at + 1] === '"') {
        cell += '"';
        at += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"' && cell === '') {
      quoted = true;
    } else if (char === mark) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[at + 1] === '\n') {
        at += 1;
      }
      rows.push([...row, cell]);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  rows.push([...row, cell]);
  return rows.map((cells) => cells.map((value) => value.trim())).filter((cells) => cells.some(Boolean));
}

const COLUMNS: Record<string, string> = {
  question: 'question',
  questions: 'question',
  answer: 'answer',
  answers: 'answer',
  category: 'category',
  topic: 'category',
  section: 'sourceSection',
  'syllabus section': 'sourceSection',
};

/** The file's text as the JSON the backend reads. Throws words for the person. */
export function importFileText(name: string, text: string): string {
  if (/\.xlsx?$/i.test(name)) {
    throw new Error('Save the spreadsheet as CSV first (File, then Save as or Download), and choose that file.');
  }
  if (!/\.(csv|tsv|txt)$/i.test(name) || /^\s*[[{]/.test(text)) {
    return text;
  }
  const [head = [], ...rows] = parseCsv(text);
  const columns = head.map((title) => COLUMNS[title.toLowerCase()] ?? null);
  if (!columns.includes('question') || !columns.includes('answer')) {
    throw new Error('The first row needs a column named Question and a column named Answer.');
  }
  return JSON.stringify(
    rows.map((cells) =>
      Object.fromEntries(
        columns.flatMap((column, index) =>
          column && (cells[index] || column === 'question' || column === 'answer')
            ? [[column, cells[index] ?? '']]
            : [],
        ),
      ),
    ),
  );
}
