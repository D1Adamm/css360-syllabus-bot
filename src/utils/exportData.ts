import type { EvaluationRecord } from '../types';

export function downloadFile(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function exportAsJson<T>(data: T[], filename: string): void {
  const content = JSON.stringify(data, null, 2);
  downloadFile(content, filename, 'application/json');
}

export function exportEvaluationsJson(evaluations: EvaluationRecord[]): void {
  exportAsJson(evaluations, 'syllabus-evaluations.json');
}
