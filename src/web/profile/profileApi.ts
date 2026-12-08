// 이력서 문서 편집 API. 공용 api.ts의 목록/조회와 함께 쓴다.
import type { Resume, ResumeRecord } from '../../shared/resume.js';

/** 서버 오류. status로 409(AI 미설정) 등을 구분한다. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json', ...init.headers } : init?.headers,
  });
  if (res.status === 401) {
    window.location.href = '/login';
    throw new ApiError('로그인이 필요합니다.', 401);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(body?.error ?? `요청 실패 (${res.status})`, res.status);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

const enc = encodeURIComponent;

export const profileApi = {
  documentTypes: () => request<string[]>('/api/editor/document-types'),
  renameDocumentType: (from: string, name: string) =>
    request<string[]>(`/api/editor/document-types/${enc(from)}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  addDocumentType: (name: string) => request<string[]>('/api/editor/document-types', { method: 'POST', body: JSON.stringify({ name }) }),
  create: (title: string, data?: Resume, documentType?: string) =>
    request<ResumeRecord>('/api/editor/resumes', { method: 'POST', body: JSON.stringify({ title, data, documentType }) }),
  duplicate: (id: string, title?: string) =>
    request<ResumeRecord>(`/api/editor/resumes/${enc(id)}/duplicate`, { method: 'POST', body: JSON.stringify({ title }) }),
  remove: (id: string) => request<void>(`/api/editor/resumes/${enc(id)}`, { method: 'DELETE' }),
  save: (id: string, title: string, data: Resume, documentType?: string) =>
    request<ResumeRecord>(`/api/resumes/${enc(id)}`, { method: 'PUT', body: JSON.stringify({ title, data, documentType }) }),
  importText: (text: string) => request<{ data: Resume }>('/api/editor/import/text', { method: 'POST', body: JSON.stringify({ text }) }),
  importJson: (data: unknown) => request<{ data: Resume }>('/api/editor/import/json', { method: 'POST', body: JSON.stringify({ data }) }),
  async exportJson(id: string): Promise<void> {
    const res = await fetch(`/api/editor/resumes/${enc(id)}/export`);
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new ApiError(body?.error ?? `내보내기 실패 (${res.status})`, res.status);
    }
    const match = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get('content-disposition') ?? '');
    const name = match ? decodeURIComponent(match[1]!) : 'resume.json';
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  },
};
