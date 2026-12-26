import { describe, expect, it } from 'vitest';
import { importFileText, parseCsv } from './questionImport';

describe('parseCsv', () => {
  it('reads quoted cells with commas, quotes and line breaks', () => {
    expect(parseCsv('\uFEFFQuestion,Answer\r\n"Late, how late?","Up to ""a day"".\nNo more."\r\n\r\n')).toEqual([
      ['Question', 'Answer'],
      ['Late, how late?', 'Up to "a day".\nNo more.'],
    ]);
  });

  it.each([';', '\t'])('reads columns split by %j', (mark) => {
    expect(parseCsv(`Question${mark}Answer\nWhen, exactly?${mark}Monday.`)[1]).toEqual(['When, exactly?', 'Monday.']);
  });
});

describe('importFileText', () => {
  it('turns a spreadsheet into the list the backend reads, whatever the column order', () => {
    const text = importFileText('q.csv', 'Notes,Answer,QUESTION,Category\nx,Monday.,When?,Schedule\n,Two.,How many?,\n');
    expect(JSON.parse(text)).toEqual([
      { answer: 'Monday.', question: 'When?', category: 'Schedule' },
      { answer: 'Two.', question: 'How many?' },
    ]);
  });

  it('keeps a row with a missing answer, so the backend can name it', () => {
    expect(JSON.parse(importFileText('q.csv', 'Question,Answer\nWhen?,\n'))).toEqual([{ question: 'When?', answer: '' }]);
  });

  it('leaves JSON alone', () => {
    expect(importFileText('q.json', '[1]')).toBe('[1]');
  });

  it('says what is missing', () => {
    expect(() => importFileText('q.csv', 'When?,Monday.')).toThrow(/column named Question/);
    expect(() => importFileText('q.xlsx', 'PK')).toThrow(/Save the spreadsheet as CSV/);
  });
});
