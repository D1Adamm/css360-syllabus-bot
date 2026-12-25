/**
 * Request paths are RELATIVE to `VITE_API_BASE_URL`, which carries the `/api`
 * prefix in deployment (`http://aiswe.uwb.edu/api`).
 *
 * So a backend route of `/api/courses/{id}/seeds` is written here as
 * `/courses/{id}/seeds`. Writing the full backend path produced
 * `…/api/api/courses/…`, which Nginx forwards unchanged and FastAPI has no
 * route for — that 404 is what made Examples, Syllabus, and the admin panels
 * report the backend as unavailable.
 *
 * Routes the backend also serves at the root (`/health`, `/rag/generate`) are
 * written here without a prefix too. They compose to `/api/health`,
 * `/api/rag/generate`, which the backend now serves as aliases — Nginx only
 * forwards `location /api/`, so the root paths never reach it from a browser.
 */

/**
 * What the classroom answer cache adds to a generate response.
 *
 * `cached` is true only when the answer was served from a stored row rather
 * than generated for this request. `cacheEntryId` names the stored row when
 * there is one. Nothing here is shown to a student: `cached` only paces how
 * the four cards fill in, and the id is recorded with a rating.
 */
export interface CachedAnswerFields {
  cached?: boolean;
  generatedAt?: string | null;
  cacheEntryId?: string | null;
}

export interface BaseModelGenerateResponse extends CachedAnswerFields {
  answer: string;
  model: string;
  responseType: 'base';
  courseId?: string;
}

export interface FineTunedGenerateResponse extends CachedAnswerFields {
  answer: string;
  model: string;
  responseType: 'fineTuned';
  courseId?: string;
  /** The course version that answered, as the backend resolved it. */
  modelVersion?: string | null;
  /** Where it was generated: `vm` (local Ollama) or `gpu` (classroom mode). */
  engine?: string | null;
  adapterLoaded: boolean;
  generationSeconds?: number | null;
}

export interface FineTunedRagGenerateResponse extends CachedAnswerFields {
  courseId: string;
  answer: string;
  model: string;
  sources: RagGenerateSource[];
  retrievedChunks: RagRetrieveResult[];
  responseType: 'fineTunedRag';
  modelVersion?: string | null;
  engine?: string | null;
  adapterLoaded: boolean;
  generationSeconds?: number | null;
}

export interface RagGenerateSource {
  chunkId: string;
  sectionTitle: string;
  text: string;
  score: number;
}

export interface RagRetrieveResult {
  chunkId: string;
  section: string;
  text: string;
  score: number;
}

export interface RagGenerateResponse extends CachedAnswerFields {
  courseId: string;
  answer: string;
  model: string;
  sources: RagGenerateSource[];
  retrievedChunks: RagRetrieveResult[];
  responseType: 'rag';
}

export { ApiError } from './httpClient';

import { getApiBaseUrl, getJson, postJson, requestJson } from './httpClient';

/**
 * Sent with each of one comparison's four requests. The backend's generation
 * queue serves a comparison's requests in the order the comparison began, so
 * a student who asked first gets all four answers first.
 */
export const COMPARISON_HEADER_NAME = 'X-Comparison-Id';

function generate<T>(
  path: string,
  json: unknown,
  fallbackErrorMessage: string,
  unreachableMessage: string,
  comparisonId?: string,
): Promise<T> {
  return requestJson<T>(path, {
    method: 'POST',
    json,
    fallbackErrorMessage,
    unreachableMessage,
    ...(comparisonId ? { headers: { [COMPARISON_HEADER_NAME]: comparisonId } } : {}),
  });
}

export async function generateBaseModel(
  courseId: string,
  question: string,
  comparisonId?: string,
): Promise<BaseModelGenerateResponse> {
  return generate<BaseModelGenerateResponse>(
    '/base-model/generate',
    { courseId, question },
    'The backend could not generate a Base response.',
    'The service could not be reached.',
    comparisonId,
  );
}

export async function generateFineTuned(
  courseId: string,
  question: string,
  comparisonId?: string,
): Promise<FineTunedGenerateResponse> {
  return generate<FineTunedGenerateResponse>(
    '/fine-tuned/generate',
    { courseId, question },
    'The backend could not generate a Fine-Tuned response.',
    'The fine-tuned model service could not be reached.',
    comparisonId,
  );
}

export async function generateFineTunedRag(
  courseId: string,
  question: string,
  topK = 4,
  comparisonId?: string,
): Promise<FineTunedRagGenerateResponse> {
  return generate<FineTunedRagGenerateResponse>(
    '/fine-tuned-rag/generate',
    { courseId, question, topK },
    'The backend could not generate a Fine-Tuned + RAG response.',
    'The fine-tuned model service could not be reached.',
    comparisonId,
  );
}

export async function generateRag(
  courseId: string,
  question: string,
  topK = 4,
  comparisonId?: string,
): Promise<RagGenerateResponse> {
  return generate<RagGenerateResponse>(
    '/rag/generate',
    { courseId, question, topK },
    'The backend could not generate a RAG response.',
    'The service could not be reached.',
    comparisonId,
  );
}

export interface SyllabusUploadResponse {
  courseId: string;
  syllabusFileName: string;
  syllabusType: string;
  syllabusStatus: string;
  fileSize: number;
  characterCount: number;
  chunkCount: number;
  /** True when this upload replaced a syllabus the course already had. */
  replaced?: boolean;
}

export interface SyllabusTextResponse {
  courseId: string;
  text: string;
  characterCount: number;
}

export async function fetchCourseSyllabusText(
  courseId: string,
): Promise<SyllabusTextResponse> {
  return getJson<SyllabusTextResponse>(
    `/courses/${courseId}/syllabus/text`,
    'The backend could not load the syllabus text for this course.',
    'The service could not be reached.',
  );
}

/** The headings of the course's syllabus, in order. Empty when there is none. */
export async function fetchSyllabusSections(courseId: string): Promise<string[]> {
  const { sections } = await getJson<{ sections: string[] }>(
    `/courses/${courseId}/syllabus/sections`,
    'The backend could not load the sections of the syllabus.',
    'The service could not be reached.',
  );
  return sections;
}

/**
 * The URL of the course's original syllabus file (course staff only). A plain
 * link: the browser opens a PDF in its own viewer, and `download` asks for a
 * download instead. Cookies travel with it because it is same-origin.
 */
export function courseSyllabusFileUrl(courseId: string, download = false): string | null {
  const base = getApiBaseUrl();
  if (!base) {
    return null;
  }
  const path = `${base}/courses/${encodeURIComponent(courseId)}/syllabus/file`;
  return download ? `${path}?download=1` : path;
}

/**
 * Whether the original file is stored: `true` or `false`, or `null` when that
 * could not be determined. A HEAD request, so no file is transferred. Courses
 * from before originals were kept have only the extracted text.
 */
export async function hasCourseSyllabusFile(courseId: string): Promise<boolean | null> {
  const url = courseSyllabusFileUrl(courseId);
  if (!url) {
    return null;
  }
  try {
    const response = await fetch(url, { method: 'HEAD', credentials: 'include' });
    if (response.ok) {
      return true;
    }
    return response.status === 404 ? false : null;
  } catch {
    return null;
  }
}

export async function uploadCourseSyllabus(
  courseId: string,
  file: File,
): Promise<SyllabusUploadResponse> {
  const formData = new FormData();
  formData.append('syllabus_file', file, file.name);

  // Multipart: the browser sets the content type and boundary itself, so the
  // form goes through as `body` rather than `json`.
  return requestJson<SyllabusUploadResponse>(`/courses/${courseId}/syllabus`, {
    method: 'POST',
    body: formData,
    fallbackErrorMessage: 'The backend could not upload the syllabus file.',
    unreachableMessage: 'The service could not be reached.',
  });
}

export type SeedReviewStatus = 'generated' | 'approved' | 'rejected' | 'edited';

export interface CourseSeedReviewRecord {
  id?: string | null;
  question?: string | null;
  answer?: string | null;
  instruction?: string | null;
  response?: string | null;
  category?: string | null;
  sourceSection?: string | null;
  factId?: string | null;
  evidenceQuote?: string | null;
  sourceChunkIds?: string[] | null;
  origin?: string | null;
  /** Punctuation/case-normalised question, written at generation time. */
  normalizedQuestionKey?: string | null;
  status?: string | null;
  reviewStatus?: string | null;
  reviewNotes?: string | null;
  originalQuestion?: string | null;
  originalAnswer?: string | null;
  /** True when the seed was human-edited; survives later approval. */
  wasEdited?: boolean | null;
  validation?: {
    score: number;
    reason: string;
    unsupportedClaims?: string[];
    components?: Record<string, number>;
  } | null;
}

export interface CourseSeedListResponse {
  courseId: string;
  count: number;
  seeds: CourseSeedReviewRecord[];
}

export interface SeedReviewResponse {
  courseId: string;
  seedId: string;
  seed: CourseSeedReviewRecord;
}

export interface SeedExportApprovedResponse {
  courseId: string;
  summary: {
    approvedCount?: number;
    exportedCount?: number;
    validatedCount?: number;
    validationPassed?: boolean;
    exportPath?: string;
    skippedCount?: number;
    existingCount?: number;
    files?: Record<string, string>;
    [key: string]: unknown;
  };
}

export interface ApprovedExportStatusResponse {
  courseId: string;
  exists: boolean;
  exportPath: string;
  exampleCount: number;
  sourceFile: string;
}

export interface PrepareTrainingSplitResponse {
  courseId: string;
  summary: {
    trainExamples?: number;
    validationExamples?: number;
    totalExamples?: number;
    /** Approved examples in the export the split read. */
    sourceExamples?: number;
    splitSeed?: number;
    manifest?: Record<string, unknown>;
    files?: Record<string, string>;
    /** SHA-256 over the train and validation files just written. */
    datasetSha256?: string;
    /** Per-record length audit against the training window. */
    lengthCheck?: {
      maxSeqLength?: number;
      flaggedCount?: number;
      flagged?: Array<{ seedId?: string; kind?: string; approxTokens?: number }>;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
}

/** The dataset digest and oversized count a split summary reports, if any. */
export function splitSummaryDetails(summary: PrepareTrainingSplitResponse['summary'] | undefined): {
  datasetSha256?: string;
  oversizedExamples: number;
  /** The questions training would refuse as too long, by id. */
  oversizedIds: string[];
} {
  const digest = summary?.datasetSha256;
  const flagged = Number(summary?.lengthCheck?.flaggedCount);
  const ids = (summary?.lengthCheck?.flagged ?? []).map((one) => String(one?.seedId ?? ''));
  return {
    ...(typeof digest === 'string' && /^[0-9a-f]{64}$/i.test(digest) ? { datasetSha256: digest } : {}),
    oversizedExamples: Number.isInteger(flagged) && flagged > 0 ? flagged : 0,
    // A question can be flagged once for each form it is trained in.
    oversizedIds: [...new Set(ids.filter(Boolean))],
  };
}

export async function listCourseSeeds(
  courseId: string,
): Promise<CourseSeedListResponse> {
  return getJson<CourseSeedListResponse>(
    `/courses/${courseId}/seeds`,
    'The backend could not load seed examples for this course.',
    'The service could not be reached.',
  );
}

export async function reviewCourseSeed(
  courseId: string,
  seedId: string,
  body: {
    reviewStatus: SeedReviewStatus;
    question?: string;
    answer?: string;
    reviewNotes?: string;
  },
): Promise<SeedReviewResponse> {
  return postJson<SeedReviewResponse>(
    `/courses/${courseId}/seeds/${encodeURIComponent(seedId)}/review`,
    body,
    'The backend could not update the seed review status.',
    'The service could not be reached.',
  );
}

export async function exportApprovedCourseSeeds(
  courseId: string,
): Promise<SeedExportApprovedResponse> {
  return postJson<SeedExportApprovedResponse>(
    `/courses/${courseId}/seeds/export-approved`,
    {},
    'The backend could not export approved seeds.',
    'The service could not be reached.',
  );
}

export async function getApprovedExportStatus(
  courseId: string,
): Promise<ApprovedExportStatusResponse> {
  return getJson<ApprovedExportStatusResponse>(
    `/courses/${courseId}/seeds/approved-export-status`,
    'The backend could not check the approved export status.',
    'The service could not be reached.',
  );
}

export async function prepareTrainingSplit(
  courseId: string,
): Promise<PrepareTrainingSplitResponse> {
  return postJson<PrepareTrainingSplitResponse>(
    `/courses/${courseId}/seeds/prepare-training-split`,
    {},
    'The backend could not prepare the training split.',
    'The service could not be reached.',
  );
}

export interface EnqueueTrainingRunBody {
  mode?: string;
  datasetRef: string;
  approvedExampleCount?: number;
  trainExamples?: number;
  validationExamples?: number;
}

export interface EnqueueTrainingRunResponse {
  courseId: string;
  runId: string;
  run: Record<string, unknown>;
}

/**
 * Queue a prepared dataset for training.
 *
 * One write to one store. The backend inserts the run into PostgreSQL inside a
 * transaction, so a 201 here means the run is durable and the admin training
 * list — which reads the same table — will show it on the very next read. The
 * Tillicum runner claims from that table too, so there is no second copy that
 * could disagree with this one.
 */
export async function enqueueTrainingRun(
  courseId: string,
  body: EnqueueTrainingRunBody,
): Promise<EnqueueTrainingRunResponse> {
  return postJson<EnqueueTrainingRunResponse>(
    `/courses/${encodeURIComponent(courseId)}/training-runs`,
    body,
    'The backend could not queue a training run.',
    'The service could not be reached.',
  );
}

export interface RetryTrainingRunResponse {
  courseId: string;
  runId: string;
  run: Record<string, unknown>;
  supersededRunId: string;
  supersededRun: Record<string, unknown>;
  requestStatus?: string | null;
}

/**
 * Retire this course's stale run and queue a replacement for the same dataset.
 *
 * The recovery path for a run PostgreSQL still believes is active when it is
 * not — a cluster job that finished without its completion callback ever
 * landing. The browser sends no state of its own: which run is current,
 * whether it may be replaced, and what the replacement inherits are all decided
 * in one backend transaction under a row lock. A second click therefore cannot
 * queue a second run; it is refused with 409.
 */
export async function retryTrainingRun(
  courseId: string,
): Promise<RetryTrainingRunResponse> {
  return postJson<RetryTrainingRunResponse>(
    `/courses/${encodeURIComponent(courseId)}/training-runs/retry`,
    {},
    'The backend could not retry this training run.',
    'The service could not be reached.',
  );
}
