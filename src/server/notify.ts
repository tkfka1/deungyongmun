// 알림: 에이전트(Grok Bot, Paseo, OpenAI dots, Meta Muse)와 웹훅으로 보내는 일은 hkaimcp/notify가 맡는다.
// 프로필이 소유자(owner)다. 프로필마다 대상, 전송 기록, 읽지 않은 이벤트가 따로 있다.
import type { DatabaseSync } from 'node:sqlite';
import type { EventDefinition, PostOptions } from 'hkaimcp';
import { createNotifier, type Notifier, type NotifyStore, type NotifyTarget, sqliteNotifyStore } from 'hkaimcp/notify';
import { WEBHOOK_EVENT_LABELS, WEBHOOK_EVENTS, type WebhookEventName } from '../shared/integrations.js';

export const EVENTS: EventDefinition[] = WEBHOOK_EVENTS.map((name) => ({
  name,
  description: WEBHOOK_EVENT_LABELS[name],
  payloadSchema: {
    type: 'object',
    properties: { id: { type: 'string', description: '바뀐 문서·공고·지원 기록의 id' }, type: { const: name }, createdAt: { type: 'string' } },
    required: ['id', 'type'],
  },
}));

export function createDymNotifier(db: DatabaseSync, post?: PostOptions): { notifier: Notifier; store: NotifyStore } {
  const store = sqliteNotifyStore(db);
  migrateLegacyWebhooks(db, store);
  // 내 컴퓨터에서 도는 앱이라 사설망 주소(NAS 등)도 허용한다. 루프백과 메타데이터 주소는 막힌다.
  const notifier = createNotifier({ store, events: EVENTS, serviceName: '등용문', policy: 'local', ...(post && { post }) });
  return { notifier, store };
}

/** 문서·공고가 바뀌면 그 id를 본문 id로 보낸다. 에이전트는 이 id로 get_resume 등을 부른다. */
export function publish(notifier: Notifier, profileId: string, event: WebhookEventName, resource: { id?: string }): Promise<string | null> {
  return notifier.emit(profileId, event, resource.id ? { id: resource.id } : {}, WEBHOOK_EVENT_LABELS[event]);
}

interface LegacyTarget {
  id: string;
  profile_id: string;
  owner_key_id: string | null;
  name: string;
  url: string;
  events: string;
  secret: string;
  provider: string;
  signing_mode: string;
  previous_secret: string | null;
  overlap_until: number | null;
  enabled: number;
  created_at: string;
  expires_at: number | null;
  verified_at: number | null;
}

/**
 * 예전 웹훅 표(webhook_targets)를 한 번 옮긴다. 예전 표는 지우지 않는다.
 * MCP 이벤트 구독은 옮기지 않는다: 클라이언트가 7일 안에 다시 구독하면 새로 생긴다.
 */
function migrateLegacyWebhooks(db: DatabaseSync, store: NotifyStore): void {
  const done = db.prepare("SELECT 1 FROM app_settings WHERE key = 'notify.migrated'").get();
  const legacy = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'webhook_targets'").get();
  if (done || !legacy) {
    if (!done) db.prepare("INSERT INTO app_settings (key, value) VALUES ('notify.migrated', ?)").run(new Date().toISOString());
    return;
  }
  const rows = db.prepare('SELECT * FROM webhook_targets WHERE expires_at IS NULL').all() as unknown as LegacyTarget[];
  for (const row of rows) {
    const provider =
      row.provider === 'standard'
        ? 'mcp-events'
        : row.provider === 'grok' && row.signing_mode === 'grok-hmac'
          ? 'grok'
          : row.provider === 'grok'
            ? 'bearer'
            : 'paseo';
    const target: NotifyTarget = {
      id: row.id,
      owner: row.profile_id,
      kind: 'webhook',
      provider,
      label: row.name,
      url: row.url,
      secret: row.secret,
      previousSecret: row.previous_secret,
      previousSecretUntil: row.overlap_until,
      events: JSON.parse(row.events) as string[],
      subscriber: null,
      // 예전에는 켜져 있으면 테스트 없이도 보냈다. 받던 곳이 끊기지 않게 확인된 것으로 옮긴다.
      verifiedAt: new Date(row.verified_at ?? Date.now()).toISOString(),
      paused: !row.enabled,
      meta: { provider: row.provider },
      expiresAt: null,
      createdAt: row.created_at,
    };
    store.saveTarget(target);
  }
  db.prepare("INSERT INTO app_settings (key, value) VALUES ('notify.migrated', ?)").run(new Date().toISOString());
}
