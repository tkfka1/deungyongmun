export const WEBHOOK_EVENT_LABELS = {
  'document.created': '문서 생성',
  'document.updated': '문서 수정',
  'document.deleted': '문서 삭제',
  'career.updated': '경력 기록 변경',
  'job.created': '공고 추가',
  'job.updated': '공고 변경',
  'job.deleted': '공고 삭제',
  'application.updated': '지원 현황 변경',
} as const;

export type WebhookEventName = keyof typeof WEBHOOK_EVENT_LABELS;
export const WEBHOOK_EVENTS = Object.keys(WEBHOOK_EVENT_LABELS) as WebhookEventName[];

export interface DeliverySummary {
  id: string;
  event: WebhookEventName | 'webhook.test';
  state: 'pending' | 'delivered' | 'failed';
  attempts: number;
  status: number | null;
  createdAt: string;
  updatedAt: string;
}

/** 화면에서 추가하는 것은 standard·grok·paseo. bearer·discord는 에이전트가 MCP로 연결한 알림이다. */
export type WebhookProvider = 'standard' | 'grok' | 'paseo' | 'bearer' | 'discord';
export type WebhookSigningMode = 'standard' | 'bearer' | 'grok-hmac';

export interface WebhookSummary {
  provider: WebhookProvider;
  signingMode: WebhookSigningMode;
  id: string;
  name: string;
  url: string;
  events: WebhookEventName[];
  enabled: boolean;
  createdAt: string;
  lastDelivery: DeliverySummary | null;
}

export interface McpKeySummary {
  id: string;
  name: string;
  createdAt: string;
}
