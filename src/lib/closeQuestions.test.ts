import { describe, expect, it } from 'vitest';
import { closeQuestions } from './closeQuestions';

const READY = [
  'What is the late work policy?',
  'When is the midterm exam?',
  'How do I contact the instructor?',
  'When is Homework 2 due?',
  'When is Homework 3 due?',
];

describe('closeQuestions', () => {
  it('puts the closest ready question first', () => {
    expect(closeQuestions('Can I turn in work late?', READY)[0]).toBe('What is the late work policy?');
    expect(closeQuestions('when is homework 3 due', READY)[0]).toBe('When is Homework 3 due?');
  });

  it('knows a few words students swap', () => {
    expect(closeQuestions('how can i reach my professor', READY)).toEqual(['How do I contact the instructor?']);
  });

  it('offers nothing when no real word is shared', () => {
    expect(closeQuestions('Is it recorded?', READY)).toEqual([]);
  });

  it('offers at most three', () => {
    expect(closeQuestions('homework late midterm instructor exam', READY)).toHaveLength(3);
  });
});
