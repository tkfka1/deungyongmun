// 설정 화면의 웹훅 관리 API (/api/integrations/webhooks). 응답 형식은 예전 그대로이고, 일은 hkaimcp/notify가 한다.
import { HkaimcpError } from 'hkaimcp';
import { type DeliveryView, type Notifier, NotifyError, type TargetView } from 'hkaimcp/notify';
import { Hono } from 'hono';
import {
  type DeliverySummary,
  WEBHOOK_EVENTS,
  type WebhookEventName,
  type WebhookProvider,
  type WebhookSigningMode,
  type WebhookSummary,
} from '../shared/integrations.js';

class HttpError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 415,
    message: string,
  ) {
    super(message);
  }
}

const LABELS: Record<WebhookProvider, string> = { standard: '웹훅', grok: 'Grok Bot', paseo: 'Paseo Hub', bearer: 'Bearer 웹훅', discord: 'Discord' };

/** 라이브러리 오류를 화면에 보일 한국어로 바꾼다. 모르는 오류는 그대로 던진다(500). */
function translate(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof HkaimcpError) {
    if (error.code === 'invalid_secret') return new HttpError(400, '서명 키나 인증 키를 확인해 주세요.');
    if (error.code === 'blocked_address') return new HttpError(400, '이 네트워크 주소로는 웹훅을 보낼 수 없습니다.');
    if (error.code === 'insecure_url') return new HttpError(400, '내부망 밖의 웹훅 주소는 HTTPS를 사용해야 합니다.');
    if (error.code === 'unresolvable') return new HttpError(400, '웹훅 주소를 확인할 수 없습니다.');
    return new HttpError(400, '웹훅 주소를 확인해 주세요.');
  }
  if (error instanceof NotifyError) {
    if (/At most/.test(error.message)) return new HttpError(409, '웹훅은 프로필마다 20개까지 추가할 수 있습니다.');
    if (/paused/.test(error.message)) return new HttpError(409, '웹훅을 먼저 활성화해 주세요.');
    if (/No such/.test(error.message)) return new HttpError(404, '웹훅을 찾을 수 없습니다.');
    if (/Unknown event/.test(error.message)) return new HttpError(400, '이벤트를 하나 이상 선택해 주세요.');
    return new HttpError(400, error.message);
  }
  throw error;
}

function uiProvider(target: TargetView): WebhookProvider {
  const saved = target.meta?.provider;
  if (saved === 'standard' || saved === 'grok' || saved === 'paseo') return saved;
  if (target.provider === 'mcp-events') return 'standard';
  return target.provider === 'grok' || target.provider === 'paseo' || target.provider === 'bearer' || target.provider === 'discord'
    ? target.provider
    : 'standard';
}

function signingMode(target: TargetView): WebhookSigningMode {
  return target.provider === 'mcp-events' ? 'standard' : target.provider === 'grok' ? 'grok-hmac' : 'bearer';
}

function deliveryView(delivery: DeliveryView): DeliverySummary {
  return {
    id: delivery.id,
    event: (delivery.type === 'test' ? 'webhook.test' : delivery.type) as DeliverySummary['event'],
    state: delivery.state === 'queued' ? 'pending' : delivery.state,
    attempts: delivery.attempts,
    status: delivery.lastStatus,
    createdAt: delivery.createdAt,
    updatedAt: delivery.updatedAt,
  };
}

function summary(target: TargetView): WebhookSummary {
  const provider = uiProvider(target);
  return {
    id: target.id,
    name: target.label ?? LABELS[provider],
    url: target.url,
    provider,
    signingMode: signingMode(target),
    events: (target.events ?? WEBHOOK_EVENTS) as WebhookEventName[],
    enabled: !target.paused,
    createdAt: target.createdAt,
    lastDelivery: target.lastDelivery ? deliveryView(target.lastDelivery) : null,
  };
}

function parseName(input: unknown): string {
  if (typeof input !== 'string' || !input.trim() || input.trim().length > 80) throw new HttpError(400, '웹훅 이름을 1~80자로 입력해 주세요.');
  return input.trim();
}

function parseEvents(input: unknown): WebhookEventName[] {
  if (!Array.isArray(input) || !input.length || input.some((name) => !(WEBHOOK_EVENTS as string[]).includes(name))) {
    throw new HttpError(400, '이벤트를 하나 이상 선택해 주세요.');
  }
  return [...new Set(input as WebhookEventName[])];
}

/** 화면에서 고른 제공자와 인증 방식을 라이브러리의 제공자로 바꾼다. */
function libraryProvider(provider: unknown, mode: unknown): { id: string; ui: WebhookProvider } {
  if (provider === undefined || provider === 'standard') {
    if (mode !== undefined && mode !== 'standard') throw new HttpError(400, '웹훅 제공자에 맞는 인증 방식을 선택해 주세요.');
    return { id: 'mcp-events', ui: 'standard' };
  }
  if (provider === 'grok') {
    if (mode === 'grok-hmac') return { id: 'grok', ui: 'grok' };
    if (mode === undefined || mode === 'bearer') return { id: 'bearer', ui: 'grok' };
  }
  if (provider === 'paseo' && (mode === undefined || mode === 'bearer')) return { id: 'paseo', ui: 'paseo' };
  throw new HttpError(400, '웹훅 제공자에 맞는 인증 방식을 선택해 주세요.');
}

export function integrationRoutes(notifier: Notifier, profileId: string): Hono {
  const app = new Hono();
  const kick = () => void notifier.deliverDue().catch((error) => console.error('[webhook] 전송 실패', error));
  const find = async (id: string) => {
    const target = (await notifier.status(profileId)).targets.find((t) => t.id === id);
    if (!target) throw new HttpError(404, '웹훅을 찾을 수 없습니다.');
    return target;
  };

  app.use('*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'DELETE' && !c.req.header('content-type')?.includes('application/json')) {
      return c.json({ error: 'JSON 요청이 필요합니다.' }, 415);
    }
    await next();
  });
  app.onError((error, c) => {
    try {
      const failure = translate(error);
      return c.json({ error: failure.message }, failure.status);
    } catch {
      console.error('[webhook] 설정 처리 실패', error);
      return c.json({ error: '웹훅 설정을 처리하지 못했습니다.' }, 500);
    }
  });

  app.get('/', async (c) => {
    const { targets } = await notifier.status(profileId);
    return c.json(targets.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(summary));
  });

  // 추가하면 바로 연결 테스트를 보낸다. 테스트가 통과한 웹훅만 알림을 받는다.
  app.post('/', async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const name = parseName(body?.name);
    const events = parseEvents(body?.events);
    const provider = libraryProvider(body?.provider, body?.signingMode);
    if (provider.ui !== 'standard' && (typeof body?.secret !== 'string' || !body.secret.trim())) throw new HttpError(400, '인증 키를 입력해 주세요.');
    const added = await notifier.addWebhook(profileId, {
      provider: provider.id,
      url: String(body?.url ?? ''),
      label: name,
      events,
      ...(provider.ui !== 'standard' && { secret: String(body?.secret).trim() }),
      meta: { provider: provider.ui },
    });
    await notifier.test(profileId, { targetId: added.id });
    return c.json({ webhook: summary(await find(added.id)), ...('secret' in added && { secret: added.secret }) }, 201);
  });

  app.patch('/:id', async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, '웹훅 설정을 입력해 주세요.');
    const target = await find(c.req.param('id'));
    const settingsChanged = body.url !== undefined || body.events !== undefined || body.secret !== undefined || body.signingMode !== undefined;
    if (body.provider !== undefined && body.provider !== uiProvider(target)) throw new HttpError(400, '다른 제공자를 이용하려면 새 웹훅을 추가해 주세요.');
    if (target.kind === 'subscription' && settingsChanged)
      throw new HttpError(409, 'MCP 구독의 주소, 이벤트, 서명 키는 클라이언트에서 다시 구독해 변경해 주세요.');
    if (target.kind === 'manual' && settingsChanged) throw new HttpError(409, '에이전트가 연결한 알림의 주소와 키는 MCP에서 다시 설정해 주세요.');
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new HttpError(400, '웹훅 활성화 값을 확인해 주세요.');
    if (body.secret !== undefined && target.provider === 'mcp-events') throw new HttpError(400, '표준 웹훅 키는 새 웹훅을 추가해 발급해 주세요.');
    if (body.signingMode !== undefined && body.signingMode !== signingMode(target)) throw new HttpError(400, '인증 방식을 바꾸려면 새 웹훅을 추가해 주세요.');
    if (target.kind === 'webhook' && settingsChanged) {
      await notifier.updateWebhook(profileId, target.id, {
        ...(body.url !== undefined && { url: String(body.url) }),
        ...(body.events !== undefined && { events: parseEvents(body.events) }),
        ...(body.secret !== undefined && { secret: String(body.secret).trim() }),
      });
    }
    await notifier.configure(profileId, target.id, {
      ...(body.name !== undefined && { label: parseName(body.name) }),
      ...(body.enabled !== undefined && { paused: !body.enabled }),
    });
    return c.json(summary(await find(target.id)));
  });

  app.delete('/:id', async (c) => {
    const { removed } = await notifier.remove(profileId, { targetId: c.req.param('id') });
    if (!removed) throw new HttpError(404, '웹훅을 찾을 수 없습니다.');
    return c.body(null, 204);
  });

  app.post('/:id/test', async (c) => {
    const target = await find(c.req.param('id'));
    if (target.paused) throw new HttpError(409, '웹훅을 먼저 활성화해 주세요.');
    const { deliveryId } = await notifier.test(profileId, { targetId: target.id });
    return c.json({ id: deliveryId }, 202);
  });

  app.get('/:id/deliveries', async (c) => {
    const target = await find(c.req.param('id'));
    return c.json((await notifier.deliveries(profileId, { targetId: target.id, limit: 50 })).map(deliveryView));
  });

  app.post('/:id/deliveries/:deliveryId/retry', async (c) => {
    const target = await find(c.req.param('id'));
    if (target.paused) throw new HttpError(409, '웹훅을 먼저 활성화해 주세요.');
    const id = c.req.param('deliveryId');
    const delivery = (await notifier.deliveries(profileId, { targetId: target.id, limit: 100 })).find((d) => d.id === id);
    if (!delivery) throw new HttpError(404, '전송 기록을 찾을 수 없습니다.');
    if (delivery.state !== 'failed') throw new HttpError(409, '실패한 전송만 다시 시도할 수 있습니다.');
    await notifier.retry(profileId, id);
    kick();
    return c.json({ id }, 202);
  });

  return app;
}
