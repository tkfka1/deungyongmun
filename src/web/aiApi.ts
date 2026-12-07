import type { Coverage } from '../shared/coverage.js';
// AI 관련 API 호출과 타입 (서버 src/server/ai/routes.ts와 맞춘다).

export interface ProviderView {
  id: string;
  kind: 'cli' | 'acp' | 'api';
  label: string;
  plan: string;
  setup: string;
  link: string;
  caution: string | null;
  command: string | null;
  installed: boolean | null;
  needsKey: boolean;
  enabled: boolean;
  isDefault: boolean;
  model: string | null;
  defaultModel: string | null;
  baseUrl: string | null;
  hasKey: boolean;
}

export interface Question {
  itemId: string | null;
  question: string;
  choices: string[];
}

export interface Message {
  id: string;
  resumeId: string;
  role: 'user' | 'assistant';
  content: string;
  jobId: string | null;
  providerId: string | null;
  model?: string | null;
  questions: Question[];
  coverage: Coverage[];
  checkedIds: string[];
  createdAt: string;
}

export interface Proposal {
  id: string;
  resumeId: string;
  messageId: string;
  itemId: string;
  before: string;
  after: string;
  reason: string;
  requirement: string | null;
  evidence: string[];
  addsClaims: boolean;
  newNumbers: string[];
  newTerms: string[];
  status: 'pending' | 'accepted' | 'rejected' | 'superseded' | 'stale';
  createdAt: string;
}

export interface Thread {
  messages: Message[];
  proposals: Proposal[];
  running: boolean;
}

export interface JobSummary {
  id: string;
  company: string;
  title: string;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: init?.body !== undefined ? { 'Content-Type': 'application/json', ...init.headers } : init?.headers,
  });
  if (res.status === 401) {
    window.location.href = '/login';
    throw new Error('로그인이 필요합니다.');
  }
  const body = res.status === 204 ? undefined : await res.json().catch(() => undefined);
  if (!res.ok) throw Object.assign(new Error((body as { error?: string } | undefined)?.error ?? `요청 실패 (${res.status})`), { body });
  return body as T;
}

const enc = encodeURIComponent;
const post = <T>(path: string, body: unknown = {}) => call<T>(path, { method: 'POST', body: JSON.stringify(body) });

export const aiApi = {
  models: (id: string) => call<{ current: string | null; options: { id: string; label: string }[]; custom: boolean }>(`/api/ai/providers/${enc(id)}/models`),
  providers: () => call<ProviderView[]>('/api/ai/providers'),
  saveProvider: (id: string, patch: Partial<{ enabled: boolean; model: string; apiKey: string; baseUrl: string }>) =>
    call<ProviderView>(`/api/ai/providers/${enc(id)}`, { method: 'PUT', body: JSON.stringify(patch) }),
  removeProvider: (id: string) => call<void>(`/api/ai/providers/${enc(id)}`, { method: 'DELETE' }),
  setDefault: (providerId: string) => call<void>('/api/ai/default', { method: 'PUT', body: JSON.stringify({ providerId }) }),
  test: (id: string) => post<{ ok: boolean; reply?: string; error?: string; seconds: number }>(`/api/ai/providers/${enc(id)}/test`),
  thread: (resumeId: string) => call<Thread>(`/api/ai/resumes/${enc(resumeId)}/thread`),
  clearThread: (resumeId: string) => call<void>(`/api/ai/resumes/${enc(resumeId)}/thread`, { method: 'DELETE' }),
  chat: (resumeId: string, body: { message: string; jobId?: string | null; providerId?: string; model?: string }) =>
    post<{ messages: Message[]; proposals: Proposal[]; error?: string }>(`/api/ai/resumes/${enc(resumeId)}/chat`, body),
  accept: (id: string, text?: string) => post<{ proposals: Proposal[] }>(`/api/ai/proposals/${enc(id)}/accept`, text === undefined ? {} : { text }),
  reject: (id: string) => post<{ proposals: Proposal[] }>(`/api/ai/proposals/${enc(id)}/reject`),
  acceptSafe: (resumeId: string) => post<{ accepted: number; proposals: Proposal[] }>(`/api/ai/resumes/${enc(resumeId)}/proposals/accept-safe`),
  rejectAll: (resumeId: string) => post<{ proposals: Proposal[] }>(`/api/ai/resumes/${enc(resumeId)}/proposals/reject-all`),
};
