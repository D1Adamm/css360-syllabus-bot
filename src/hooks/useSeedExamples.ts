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
  }, [courseId]);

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

  const deleteSeed = useCallback((id: string) => deleteSeedExample(courseId, id), [courseId]);

  return {
    seeds,
    loading,
    error,
    saving,
    addSeed,
    deleteSeed,
  };
}
