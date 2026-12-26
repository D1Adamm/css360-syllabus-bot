import { describe, expect, it } from 'vitest';
import {
  getModelReadiness,
  RECOMMENDED_APPROVED_EXAMPLES,
} from './modelStatus';

describe('getModelReadiness', () => {
  it('is derived from approved examples only', () => {
    expect(getModelReadiness(54)).toEqual({
      approved: 54,
      hasEnough: true,
      remaining: 0,
    });
    expect(getModelReadiness(10)).toEqual({
      approved: 10,
      hasEnough: false,
      remaining: RECOMMENDED_APPROVED_EXAMPLES - 10,
    });
  });
});
