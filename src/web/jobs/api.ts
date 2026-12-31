// 공고·지원 공고 화면이 쓰는 API. 401이면 로그인으로 보낸다.
import type { CareerRecommendation, CareerResumeSelection } from '../../shared/career.js';
import type { ApplicationStatus, JobCover, JobInsight, JobPosting, JobReview, RequirementReview } from '../../shared/job.js';
import type { ResumeSummary } from '../api';

export { APPLICATION_STATUSES, type ApplicationStatus } from '../../shared/job.js';

export interface Application {
  id: string;
  jobId: string | null;
  company: string;
  title: string;
  status: ApplicationStatus;
  /** YYYY-MM-DD */
  appliedAt: string | null;
  submittedVersion: number | null;
  nextStep: string;
  note: string;
  resumeId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApplicationVersion {
  version: number;
  resumeId: string;
  title: string;
  documentType: string;
  createdAt: string;
  hasSubmissionPdf: boolean;
}

export interface ApplicationDetail extends Application {
  versions: ApplicationVersion[];
  linkedResumeIds: string[];
}

export type ApplicationSummary = Application & { versionCount: number };

export interface FitView {
  score: number;
  matched: string[];
  missing: string[];
  requiredYears: number | null;
  resumeYears: number | null;
  notes: string[];
  resumeId: string;
}

export interface JobDocumentsState {
  documents: Array<ResumeSummary & { hasSubmissionPdf: boolean }>;
  tailoredResumeId: string | null;
  fit: FitView | null;
}

export interface JobDetail extends JobPosting, JobDocumentsState {
  application: Application | null;
}

export interface JobListItem extends JobPosting {
  applicationId: string | null;
  documentCount: number;
}

export type JobListFilter = 'all' | JobPosting['status'];

export interface CollectResult {
  added: number;
  skipped: number;
  errors: string[];
}

export interface NewJobInput {
  company: string;
  title: string;
  description: string;
  location?: string;
  experience?: string;
  url?: string;
}

export type JobCoverInput = Omit<JobCover, 'revision'> & {
  mimeType: 'image/jpeg';
  data: string;
};

export class JobsApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly existingJobId?: string,
  ) {
    super(message);
    this.name = 'JobsApiError';
  }
}

export function errorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : '요청에 실패했습니다.';
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json', ...init.headers } : init?.headers,
  });
  if (res.status === 401) {
    window.location.href = '/login';
    throw new JobsApiError('로그인이 필요합니다.', 401);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string; code?: string; job?: { id?: unknown } } | null;
    if (body?.code === 'profile_required') {
      window.dispatchEvent(new Event('dym:profile-required'));
      throw new Error(body.error);
    }
    const existingJobId = res.status === 409 && typeof body?.job?.id === 'string' ? body.job.id : undefined;
    throw new JobsApiError(body?.error ?? `요청 실패 (${res.status})`, res.status, existingJobId);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

const enc = encodeURIComponent;
const profileHeaders = (id: string) => ({ 'X-Dym-Profile': id });

export function coverUrl(id: string, revision: string, size: 'thumb' | 'wide' | 'full') {
  return `/api/jobs/${enc(id)}/cover?revision=${enc(revision)}&size=${size}`;
}

export const jobsApi = {
  review: (profileId: string, id: string, signal: AbortSignal) =>
    request<JobReview>(`/api/jobs/${enc(id)}/review`, { headers: profileHeaders(profileId), signal }),
  requestReview: (profileId: string, id: string, revision: string | null, question: string | null) =>
    request<JobReview>(`/api/jobs/${enc(id)}/review`, { method: 'PUT', headers: profileHeaders(profileId), body: JSON.stringify({ revision, question }) }),
  saveCover: (profileId: string, id: string, image: JobCoverInput, expectedRevision?: string) =>
    request<JobCover>(`/api/jobs/${enc(id)}/cover`, {
      method: 'PUT',
      headers: profileHeaders(profileId),
      body: JSON.stringify({ ...image, expectedRevision }),
    }),
  removeCover: (profileId: string, id: string, revision: string) =>
    request<void>(`/api/jobs/${enc(id)}/cover?revision=${enc(revision)}`, { method: 'DELETE', headers: profileHeaders(profileId) }),
  importJob: (body: { text?: string; url?: string; image?: { mimeType: string; data: string } }, signal: AbortSignal) =>
    request<Required<NewJobInput> & { warning: string }>('/api/jobs/import', { method: 'POST', body: JSON.stringify(body), signal }),
  openResume: (id: string, careerIds?: string[], careerDrafts?: CareerResumeSelection[]) =>
    request<{ resumeId: string }>(`/api/jobs/${enc(id)}/resume`, { method: 'POST', body: JSON.stringify({ careerIds, careerDrafts }) }),
  requirements: (id: string, ai: boolean, signal: AbortSignal) =>
    request<RequirementReview>(`/api/jobs/${enc(id)}/requirements`, { method: ai ? 'POST' : 'GET', signal, ...(ai ? { body: '{}' } : {}) }),
  careerRecommendations: (id: string) => request<CareerRecommendation[]>(`/api/jobs/${enc(id)}/career-recommendations`),
  resumeTarget: (resumeId: string, jobId: string | null) =>
    request<JobPosting | null>(`/api/jobs/resume-target/${enc(resumeId)}${jobId ? `?jobId=${enc(jobId)}` : ''}`),
  list(profileId: string, filter: JobListFilter, q: string, sort: 'recent' | 'fit') {
    const params = new URLSearchParams();
    // 전체는 숨김을 빼는 기본 목록. 숨김만 보려면 status=hidden.
    if (filter !== 'all') params.set('status', filter);
    const query = q.trim();
    if (query) params.set('q', query);
    if (sort === 'fit') params.set('sort', 'fit');
    const qs = params.toString();
    return request<JobListItem[]>(qs ? `/api/jobs?${qs}` : '/api/jobs', { headers: profileHeaders(profileId) });
  },
  get: (id: string) => request<JobDetail>(`/api/jobs/${enc(id)}`),
  linkDocument: (jobId: string, documentId: string, primary: boolean) =>
    request<JobDocumentsState>(`/api/jobs/${enc(jobId)}/documents/${enc(documentId)}`, {
      method: 'PUT',
      body: JSON.stringify({ primary }),
    }),
  unlinkDocument: (jobId: string, documentId: string) =>
    request<JobDocumentsState>(`/api/jobs/${enc(jobId)}/documents/${enc(documentId)}`, { method: 'DELETE' }),
  collect(profileId: string, keyword: string, maxPages: number, years?: number) {
    const body: { keyword: string; maxPages: number; years?: number } = { keyword, maxPages };
    if (years !== undefined) body.years = years;
    return request<CollectResult>('/api/jobs/collect', { method: 'POST', headers: profileHeaders(profileId), body: JSON.stringify(body) });
  },
  create: (profileId: string, input: NewJobInput & { cover?: JobCoverInput }) =>
    request<JobPosting>('/api/jobs', { method: 'POST', headers: profileHeaders(profileId), body: JSON.stringify(input) }),
  patch: (id: string, patch: Partial<NewJobInput> & { status?: JobPosting['status'] }) =>
    request<JobPosting>(`/api/jobs/${enc(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  remove: (id: string) => request<void>(`/api/jobs/${enc(id)}`, { method: 'DELETE' }),
  analyze: (id: string, providerId: string, model: string | undefined, signal: AbortSignal) =>
    request<JobInsight>(`/api/jobs/${enc(id)}/insights`, { method: 'POST', signal, body: JSON.stringify({ providerId, model }) }),
  applications: () => request<ApplicationSummary[]>('/api/jobs/applications'),
  application: (id: string) => request<ApplicationDetail>(`/api/jobs/applications/${enc(id)}`),
  saveVersion: (id: string, resumeId: string) =>
    request<ApplicationDetail>(`/api/jobs/applications/${enc(id)}/versions`, { method: 'POST', body: JSON.stringify({ resumeId }) }),
  setSubmission: (app: Application, version: number | null, appliedAt?: string | null) =>
    request<ApplicationDetail>(`/api/jobs/applications/${enc(app.id)}/submission`, {
      method: 'PUT',
      body: JSON.stringify({ version, previousVersion: app.submittedVersion, expectedUpdatedAt: app.updatedAt, appliedAt }),
    }),
  addApplication: (body: { jobId: string }) => request<Application>('/api/jobs/applications', { method: 'POST', body: JSON.stringify(body) }),
  patchApplication: (id: string, patch: Partial<Pick<Application, 'status' | 'appliedAt' | 'nextStep' | 'note'>>) =>
    request<Application>(`/api/jobs/applications/${enc(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteApplication: (id: string) => request<void>(`/api/jobs/applications/${enc(id)}`, { method: 'DELETE' }),
};
