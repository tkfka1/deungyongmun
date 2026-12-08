import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Hono } from 'hono';
import { z } from 'zod';
import { WEBHOOK_EVENTS, type WebhookEventName, type WebhookSummary } from '../shared/integrations.js';
import { WebhookError } from './webhooks.js';

const id = z.string().min(1).max(128);
const provider = z.enum(['grok', 'paseo']);
const output = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

interface GrokSetup {
  prepareGrok(input: { url: string; events?: WebhookEventName[]; rotateSecret?: boolean }): Promise<unknown>;
  testGrok(setupId: string): Promise<unknown>;
}

export function registerNotificationTools(server: McpServer, settings: Hono, grok: GrokSetup) {
  async function call(method: string, path: string, body?: unknown) {
    const response = await settings.request('http://localhost' + path, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const result: unknown = response.status === 204 ? {} : await response.json();
    return { ...output(result), ...(response.ok ? {} : { isError: true }) };
  }

  server.registerTool(
    'get_notification_webhook',
    {
      description: '이 MCP 연결 키가 직접 등록한 웹훅과 최근 전송 결과를 확인합니다. URL과 키는 알림을 받을 서비스에서 발급합니다.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => call('GET', '/'),
  );
  server.registerTool(
    'set_notification_webhook',
    {
      description: 'Grok Bot 루틴 또는 Paseo Hub 트리거의 수신 주소와 키를 저장합니다. 기존 연결을 바꾸려면 id를 함께 지정합니다.',
      inputSchema: {
        id: id.optional(),
        provider,
        url: z.url().max(2000),
        secret: z.string().min(1).max(512),
        events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length),
      },
      annotations: { destructiveHint: false, openWorldHint: true },
    },
    async ({ id: webhookId, provider: kind, url, secret, events }) => {
      if (!webhookId) {
        return call('POST', '/', { provider: kind, name: kind === 'grok' ? 'Grok Bot' : 'Paseo Hub', url, secret, events });
      }
      const response = await settings.request('http://localhost/');
      const hooks = (await response.json()) as WebhookSummary[];
      if (!hooks.some((hook) => hook.id === webhookId && hook.provider === kind)) {
        return { ...output({ error: '이 연결 키에 해당 수신 서비스로 저장된 웹훅이 없습니다.' }), isError: true };
      }
      return call('PATCH', '/' + encodeURIComponent(webhookId), { url, secret, events });
    },
  );
  server.registerTool(
    'test_notification_webhook',
    {
      description: '저장한 웹훅에 테스트 전송을 예약합니다. 이후 get_notification_webhook에서 결과를 확인합니다.',
      inputSchema: { id },
      annotations: { destructiveHint: false, openWorldHint: true },
    },
    ({ id: webhookId }) => call('POST', '/' + encodeURIComponent(webhookId) + '/test'),
  );
  server.registerTool(
    'remove_notification_webhook',
    {
      description: '이 MCP 연결 키가 등록한 웹훅을 해제합니다.',
      inputSchema: { id },
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    ({ id: webhookId }) => call('DELETE', '/' + encodeURIComponent(webhookId)),
  );

  async function setup(action: () => Promise<unknown>) {
    try {
      return output(await action());
    } catch (error) {
      if (error instanceof WebhookError) return { ...output({ error: error.message }), isError: true };
      throw error;
    }
  }

  server.registerTool(
    'prepare_grok_webhook',
    {
      description:
        'Grok 루틴의 POST 주소에 발신 서명 연결을 준비합니다. senderSecret이 반환되면 Grok 루틴의 set_sender_secret에 설정한 뒤 test_grok_webhook을 호출하세요.',
      inputSchema: {
        url: z.url().max(2000),
        events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length).optional(),
        rotateSecret: z.boolean().optional(),
      },
      annotations: { destructiveHint: false, openWorldHint: true },
    },
    (input) => setup(() => grok.prepareGrok(input)),
  );
  server.registerTool(
    'test_grok_webhook',
    {
      description: '준비한 Grok 루틴에 서명된 테스트를 보냅니다. 수신기가 성공으로 응답하면 새 연결을 활성화합니다.',
      inputSchema: { setupId: z.uuid() },
      annotations: { destructiveHint: false, openWorldHint: true },
    },
    ({ setupId }) => setup(() => grok.testGrok(setupId)),
  );
}
