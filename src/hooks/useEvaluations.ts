import { useCallback, useState } from 'react';
import { useAdminPreview } from '../context/AdminPreviewContext';
import { useCourseId } from '../context/CourseContext';
import { createEvaluation, previewEvaluation } from '../lib/evaluationsDb';
import type { EvaluationRecord } from '../types';

/** Saves a rating in the course that is open. */
export function useEvaluations() {
  const courseId = useCourseId();
  const preview = useAdminPreview();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const addEvaluation = useCallback(
    async (evaluation: EvaluationRecord): Promise<EvaluationRecord> => {
      setSaving(true);
      setSaveError(null);
      try {
        // In an administrator's preview the rating goes to the route that
        // validates it and stores nothing. See AdminPreviewContext.
        return await (preview ? previewEvaluation : createEvaluation)(courseId, evaluation);
      } catch (error) {
        setSaveError(error instanceof Error ? error.message : 'Could not save the rating.');
        throw error;
      } finally {
        setSaving(false);
      }
    },
    [courseId, preview],
  );

  const clearSaveError = useCallback(() => setSaveError(null), []);
  return { saving, saveError, addEvaluation, clearSaveError };
}
