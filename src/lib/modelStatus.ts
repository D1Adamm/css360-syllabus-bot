/** Minimum approved examples before training a model is worthwhile. */
export const RECOMMENDED_APPROVED_EXAMPLES = 30;

export interface ModelReadiness {
  approved: number;
  /** Enough approved examples to be worth training on. */
  hasEnough: boolean;
  remaining: number;
}

/**
 * Whether a course has enough approved examples to be worth training on.
 *
 * Depends only on review status, never on the export or the registry.
 */
export function getModelReadiness(approved: number): ModelReadiness {
  return {
    approved,
    hasEnough: approved >= RECOMMENDED_APPROVED_EXAMPLES,
    remaining: Math.max(0, RECOMMENDED_APPROVED_EXAMPLES - approved),
  };
}
