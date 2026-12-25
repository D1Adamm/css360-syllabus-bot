import { useCallback, useEffect, useState } from 'react';
import { useCourseId } from '../context/CourseContext';
import {
  createSeedExample,
  deleteSeedExample,
  subscribeToSeedExamples,
} from '../lib/seedExamplesDb';
import type { SeedExample } from '../types';

interface UseSeedExamplesResult {
  seeds: SeedExample[];
  loading: boolean;
  error: string | null;
  retry: () => void;
  saving: boolean;
  addSeed: (seed: SeedExample) => Promise<void>;
  deleteSeed: (id: string) => Promise<void>;
}

/** Course-scoped seed examples from the `seed_examples` table. */
export function useSeedExamples(): UseSeedExamplesResult {
  const courseId = useCourseId();
  const [seeds, setSeeds] = useState<SeedExample[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setLoading(true);
    setSeeds([]);
    setError(null);

    const unsubscribe = subscribeToSeedExamples(
      courseId,
      (nextSeeds) => {
        setSeeds(nextSeeds);
        setError(null);
        setLoading(false);
      },
      (message) => {
        setError(message);
        setLoading(false);
      },
    );

    return unsubscribe;
  }, [courseId, attempt]);

  const retry = useCallback(() => setAttempt((one) => one + 1), []);

  // A failure is thrown to the page, which knows what it was doing.
  const addSeed = useCallback(
    async (seed: SeedExample) => {
      setSaving(true);
      try {
        await createSeedExample(courseId, seed);
      } finally {
        setSaving(false);
      }
    },
    [courseId],
  );

  const deleteSeed = useCallback(
    async (id: string) => {
      await deleteSeedExample(courseId, id);
      setSeeds((current) => current.filter((seed) => seed.id !== id));
    },
    [courseId],
  );

  return {
    seeds,
    loading,
    error,
    retry,
    saving,
    addSeed,
    deleteSeed,
  };
}
