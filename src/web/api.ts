import type { DeliverySummary, McpKeySummary, WebhookEventName, WebhookProvider, WebhookSummary } from '../shared/integrations.js';
import type { Annotation, ResumeRecord } from '../shared/resume.js';

export interface ServerInfo {
  name: string;
  version: string;
  host: string;
  auth: boolean;
  dataDir: string;
}

export type ResumeSummary = Omit<ResumeRecord, 'data'>;
export type ResumeDetails = ResumeRecord & { hasSubmissionPdf: boolean };

export interface McpOAuthGrant {
  profileAddress: boolean;
  muse?: true;
  id: string;
  host: string;
  write: boolean;
  name: string;
  createdAt: string;
  /** 마지막으로 list_unread_activity를 부른 때(Meta Muse 같은 정기 확인). */
  lastPoll?: string | null;
}

export interface McpOAuthStatus {
  mcpUrl: string | null;
  issuer: string | null;
  grants: McpOAuthGrant[];
}

type WebhookInput = { name: string; url: string; events: WebhookEventName[]; provider?: WebhookProvider; secret?: string };
const webhooks = '/api/integrations/webhooks';
const webhookPath = (id: string) => `${webhooks}/${encodeURIComponent(id)}`;

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json', ...init.headers } : init?.headers,
  });
  if (res.status === 401) {
    window.location.href = '/login';
    throw new Error('로그인이 필요합니다.');
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `요청 실패 (${res.status})`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

// 다른 탭에서 프로필을 바꾼 뒤 이전 설정 화면으로 연결을 발급하거나 폐기하지 않도록 한다.
const mcpHeaders = (profileId: string) => ({ 'X-Dym-Profile': profileId });

export const api = {
  mcpKeys: (profileId: string) => request<McpKeySummary[]>('/api/mcp/keys', { headers: mcpHeaders(profileId) }),
  issueMcpKey: (profileId: string, name: string, write: boolean) =>
    request<McpKeySummary & { key: string }>('/api/mcp/keys', { method: 'POST', headers: mcpHeaders(profileId), body: JSON.stringify({ name, write }) }),
  revokeMcpKey: (profileId: string, id: string) =>
    request<void>(`/api/mcp/keys/${encodeURIComponent(id)}`, { method: 'DELETE', headers: mcpHeaders(profileId) }),
  finishMuseSetup: (profileId: string) => request<void>('/api/onboarding/muse/finish', { method: 'POST', headers: mcpHeaders(profileId), body: '{}' }),
  mcpOAuth: (profileId: string, signal?: AbortSignal) => request<McpOAuthStatus>('/api/mcp/oauth', { headers: mcpHeaders(profileId), signal }),
  revokeMcpOAuth: (profileId: string, id: string) =>
    request<void>(`/api/mcp/oauth/${encodeURIComponent(id)}`, { method: 'DELETE', headers: mcpHeaders(profileId) }),
  webhooks: () => request<WebhookSummary[]>(webhooks),
  createWebhook: (input: WebhookInput) => request<{ webhook: WebhookSummary; secret?: string }>(webhooks, { method: 'POST', body: JSON.stringify(input) }),
  updateWebhook: (id: string, input: Partial<WebhookInput & { enabled: boolean }>) =>
    request<WebhookSummary>(webhookPath(id), { method: 'PATCH', body: JSON.stringify(input) }),
  deleteWebhook: (id: string) => request<void>(webhookPath(id), { method: 'DELETE' }),
  testWebhook: (id: string) => request<{ id: string }>(`${webhookPath(id)}/test`, { method: 'POST', body: '{}' }),
  webhookDeliveries: (id: string) => request<DeliverySummary[]>(`${webhookPath(id)}/deliveries`),
  retryWebhookDelivery: (id: string, deliveryId: string) =>
    request<{ id: string }>(`${webhookPath(id)}/deliveries/${encodeURIComponent(deliveryId)}/retry`, { method: 'POST', body: '{}' }),
  info: () => request<ServerInfo>('/api/info'),
  resumes: () => request<ResumeSummary[]>('/api/resumes'),
  resume: (id: string) => request<ResumeDetails>(`/api/resumes/${encodeURIComponent(id)}`),
  annotations: (id: string) => request<Annotation[]>(`/api/resumes/${encodeURIComponent(id)}/annotations`),
  saveAnnotation: (id: string, itemId: string, comment: string) =>
    request<Annotation>(`/api/resumes/${encodeURIComponent(id)}/annotations/${encodeURIComponent(itemId)}`, {
      method: 'PUT',
      body: JSON.stringify({ comment }),
    }),
  deleteAnnotation: (id: string, itemId: string) =>
    request<void>(`/api/resumes/${encodeURIComponent(id)}/annotations/${encodeURIComponent(itemId)}`, { method: 'DELETE' }),
  async downloadPdf(id: string): Promise<void> {
    const res = await fetch(`/api/resumes/${encodeURIComponent(id)}/pdf`);
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error ?? `PDF 생성 실패 (${res.status})`);
    }
    const disposition = res.headers.get('content-disposition') ?? '';
    const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
    const name = match ? decodeURIComponent(match[1]!) : 'resume.pdf';
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  },
};
