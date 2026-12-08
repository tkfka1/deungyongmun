import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  type DeliverySummary,
  WEBHOOK_EVENTS,
  type WebhookEventName,
  type WebhookProvider,
  type WebhookSigningMode,
  type WebhookSummary,
} from '../shared/integrations.js';

const MAX_TARGETS = 20;
const MAX_PENDING = 250;
const MAX_HISTORY = 50;
const RETRY_DELAYS = [15_000, 60_000, 5 * 60_000, 30 * 60_000];
const MAX_TTL = 7 * 24 * 60 * 60_000;
const VERIFIED_AGE = 6 * 60 * 60_000;
const SECRET_OVERLAP = 5 * 60_000;
const GROK_SETUP_TTL = 15 * 60_000;
const defaultTimeout = 8_000;
const eventNames = new Set<string>(WEBHOOK_EVENTS);

export class WebhookError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 415 | 502,
    message: string,
  ) {
    super(message);
  }
}

interface TargetRow {
  id: string;
  profile_id: string;
  owner_key_id: string | null;
  name: string;
  url: string;
  events: string;
  secret: string;
  provider: WebhookProvider;
  signing_mode: WebhookSigningMode;
  previous_secret: string | null;
  overlap_until: number | null;
  enabled: number;
  created_at: string;
  expires_at: number | null;
  verified_at: number | null;
}

interface DeliveryRow {
  id: string;
  target_id: string;
  event: WebhookEventName | 'webhook.test';
  resource_id: string | null;
  state: DeliverySummary['state'];
  attempts: number;
  status: number | null;
  created_at: string;
  updated_at: string;
  due_at: number;
}

interface GrokSetupRow {
  id: string;
  url: string;
  events: string;
  secret: string;
}

type Destination = { address: string; family: number };
type Send = (
  target: { url: URL; destination: Destination },
  body: string,
  headers: Record<string, string>,
  signal: AbortSignal,
) => Promise<{
  status: number;
  body: string;
}>;

const forbidden = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['192.0.0.0', 24],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  forbidden.addSubnet(network, bits, 'ipv4');
forbidden.addAddress('100.100.100.200', 'ipv4'); // Aliyun metadata
forbidden.addAddress('168.63.129.16', 'ipv4'); // Azure platform endpoint
const privateAddresses = new BlockList();
privateAddresses.addSubnet('10.0.0.0', 8, 'ipv4');
privateAddresses.addSubnet('100.64.0.0', 10, 'ipv4');
privateAddresses.addSubnet('172.16.0.0', 12, 'ipv4');
privateAddresses.addSubnet('192.168.0.0', 16, 'ipv4');
privateAddresses.addSubnet('fc00::', 7, 'ipv6');
const routableV6 = new BlockList();
routableV6.addSubnet('2000::', 3, 'ipv6');
routableV6.addSubnet('fc00::', 7, 'ipv6');
for (const [network, bits] of [
  ['2001::', 23], // Special-purpose addresses including Teredo
  ['2002::', 16], // 6to4 embeds an IPv4 destination
  ['fd00:ec2::', 32], // AWS metadata
] as const)
  forbidden.addSubnet(network, bits, 'ipv6');

function hostOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '');
}

function callbackUrl(value: unknown): URL {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 2000) throw new WebhookError(400, '웹훅 주소를 확인해 주세요.');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new WebhookError(400, '웹훅 주소를 확인해 주세요.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || Buffer.byteLength(url.href) > 2000) {
    throw new WebhookError(400, '사용자 정보와 프래그먼트가 없는 HTTP 또는 HTTPS 주소를 입력해 주세요.');
  }
  return url;
}

function allowedAddress({ address, family }: Destination): boolean {
  if (family === 4) return !forbidden.check(address, 'ipv4');
  return family === 6 && routableV6.check(address, 'ipv6') && !forbidden.check(address, 'ipv6');
}

async function resolveDestination(url: URL, signal: AbortSignal): Promise<Destination> {
  const host = hostOf(url);
  const family = isIP(host);
  let addresses: Destination[];
  try {
    if (family) addresses = [{ address: host, family }];
    else {
      let onAbort: (() => void) | undefined;
      try {
        addresses = await Promise.race([
          lookup(host, { all: true }),
          new Promise<never>((_, reject) => {
            onAbort = () => reject(signal.reason);
            if (signal.aborted) onAbort();
            else signal.addEventListener('abort', onAbort, { once: true });
          }),
        ]);
      } finally {
        if (onAbort) signal.removeEventListener('abort', onAbort);
      }
    }
  } catch {
    throw new WebhookError(502, '웹훅 주소를 확인할 수 없습니다.');
  }
  const first = addresses[0];
  if (!first || !addresses.every(allowedAddress)) throw new WebhookError(400, '이 네트워크 주소로는 웹훅을 보낼 수 없습니다.');
  if (url.protocol === 'http:' && !addresses.every(({ address, family }) => privateAddresses.check(address, family === 4 ? 'ipv4' : 'ipv6'))) {
    throw new WebhookError(400, '내부망 밖의 웹훅 주소는 HTTPS를 사용해야 합니다.');
  }
  return first;
}

const sendHttp: Send = ({ url, destination }, body, headers, signal) =>
  new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(
      url,
      {
        method: 'POST',
        agent: false,
        signal,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers },
        lookup: (_host, options, done) => {
          if (options.all) done(null, [destination]);
          else done(null, destination.address, destination.family);
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let length = 0;
        res.on('data', (chunk: Buffer) => {
          length += chunk.length;
          if (length > 4096) res.destroy(new Error('Webhook response too large'));
          else chunks.push(chunk);
        });
        res.once('error', reject);
        res.once('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.once('error', reject);
    req.end(body);
  });

function signingKey(secret: string): Buffer {
  const encoded = /^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(secret)?.[1] ?? '';
  const key = Buffer.from(encoded, 'base64');
  if (key.length < 24 || key.length > 64 || key.toString('base64').replace(/=+$/, '') !== encoded.replace(/=+$/, '')) {
    throw new WebhookError(400, '유효한 whsec_ 웹훅 서명 키를 입력해 주세요.');
  }
  return key;
}

function signedHeaders(target: Pick<TargetRow, 'id' | 'secret' | 'previous_secret' | 'overlap_until'>, id: string, body: string): Record<string, string> {
  const now = Date.now();
  const timestamp = String(Math.floor(now / 1000));
  const sign = (secret: string) => `v1,${createHmac('sha256', signingKey(secret)).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
  const signatures = [sign(target.secret)];
  if (target.previous_secret && target.overlap_until && target.overlap_until > now) signatures.push(sign(target.previous_secret));
  return {
    'webhook-id': id,
    'webhook-timestamp': timestamp,
    'webhook-signature': signatures.join(' '),
    'X-MCP-Subscription-Id': target.id,
  };
}

function grokHeaders(secret: string, id: string, body: string): Record<string, string> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex');
  return { 'X-Grokbot-Signature': `t=${timestamp},v1=${signature}`, 'Idempotency-Key': id };
}

function deliveryRequest(target: TargetRow, delivery: DeliveryRow): { body: string; headers: Record<string, string> } {
  const id = delivery.id;
  if (target.provider !== 'standard') {
    const body = JSON.stringify({
      id: delivery.resource_id ?? id,
      type: delivery.event === 'webhook.test' ? 'test' : delivery.event,
    });
    if (target.signing_mode === 'grok-hmac') return { body, headers: grokHeaders(target.secret, id, body) };
    return { body, headers: { Authorization: `Bearer ${target.secret}`, 'Idempotency-Key': id } };
  }
  const data = delivery.resource_id ? { id: delivery.resource_id } : {};
  const body = JSON.stringify(
    target.expires_at === null
      ? { type: delivery.event, timestamp: delivery.created_at, data }
      : { eventId: id, name: delivery.event, timestamp: delivery.created_at, data, cursor: null },
  );
  return { body, headers: signedHeaders(target, id, body) };
}

function deliveryView(row: DeliveryRow): DeliverySummary {
  return {
    id: row.id,
    event: row.event,
    state: row.state,
    attempts: row.attempts,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseName(input: unknown): string {
  const name = typeof input === 'string' ? input.trim() : '';
  if (!name || name.length > 80 || /\p{Cc}/u.test(name)) throw new WebhookError(400, '웹훅 이름을 1~80자로 입력해 주세요.');
  return name;
}

function parseProvider(input: unknown): WebhookProvider {
  if (input === undefined || input === 'standard') return 'standard';
  if (input === 'grok' || input === 'paseo') return input;
  throw new WebhookError(400, '웹훅 제공자를 확인해 주세요.');
}

function parseSigningMode(provider: WebhookProvider, input: unknown): WebhookSigningMode {
  if (provider === 'standard' && (input === undefined || input === 'standard')) return 'standard';
  if (provider !== 'standard' && (input === undefined || input === 'bearer')) return 'bearer';
  if (provider === 'grok' && input === 'grok-hmac') return 'grok-hmac';
  throw new WebhookError(400, '웹훅 제공자에 맞는 인증 방식을 선택해 주세요.');
}

function parseProviderSecret(input: unknown): string {
  const value = typeof input === 'string' ? input.trim() : '';
  // Header credentials may contain printable ASCII only, as in the trigger setup form.
  if (!/^[!-~]{1,512}$/.test(value)) throw new WebhookError(400, '수신 서비스에서 발급한 웹훅 키를 입력해 주세요.');
  return value;
}

function parseEvents(input: unknown): WebhookEventName[] {
  if (
    !Array.isArray(input) ||
    !input.length ||
    input.length > WEBHOOK_EVENTS.length ||
    !input.every((value) => typeof value === 'string' && eventNames.has(value))
  ) {
    throw new WebhookError(400, '보낼 이벤트를 선택해 주세요.');
  }
  return [...new Set<WebhookEventName>(input)];
}

export function webhookSubscriptionId(profileId: string, keyId: string, event: WebhookEventName, url: string): string {
  return (
    'sub_' +
    createHash('sha256')
      .update(JSON.stringify([profileId, keyId, event, callbackUrl(url).href]))
      .digest('hex')
  );
}

function grokTargetId(profileId: string, keyId: string): string {
  return `grok_${createHash('sha256')
    .update(JSON.stringify([profileId, keyId]))
    .digest('hex')}`;
}

function checkKey(isAuthorized?: () => boolean): void {
  if (isAuthorized && !isAuthorized()) throw new WebhookError(404, '유효한 MCP 연결 키를 찾을 수 없습니다.');
}

export class WebhookService {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly abort = new AbortController();
  private running = false;
  private active: {
    target: TargetRow;
    delivery: DeliveryRow;
    controller: AbortController;
  } | null = null;

  constructor(
    private readonly db: DatabaseSync,
    private readonly send: Send = sendHttp,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS webhook_targets (
        id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        owner_key_id TEXT,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        events TEXT NOT NULL,
        secret TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'standard',
        signing_mode TEXT NOT NULL DEFAULT 'standard',
        previous_secret TEXT,
        overlap_until INTEGER,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        expires_at INTEGER,
        verified_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS webhook_targets_profile ON webhook_targets(profile_id, owner_key_id);
      CREATE TABLE IF NOT EXISTS webhook_deliveries (
        id TEXT PRIMARY KEY,
        target_id TEXT NOT NULL REFERENCES webhook_targets(id) ON DELETE CASCADE,
        event TEXT NOT NULL,
        resource_id TEXT,
        state TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        status INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        due_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS webhook_deliveries_due ON webhook_deliveries(state, due_at);
      CREATE INDEX IF NOT EXISTS webhook_deliveries_target ON webhook_deliveries(target_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS webhook_grok_setups (
        id TEXT NOT NULL UNIQUE,
        profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        owner_key_id TEXT NOT NULL,
        url TEXT NOT NULL,
        events TEXT NOT NULL,
        secret TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (profile_id, owner_key_id)
      );
      CREATE INDEX IF NOT EXISTS webhook_grok_setups_expiry ON webhook_grok_setups(expires_at);
    `);
    const columns = db.prepare("SELECT name FROM pragma_table_info('webhook_targets')").all() as { name: string }[];
    if (!columns.some(({ name }) => name === 'provider')) {
      db.exec("ALTER TABLE webhook_targets ADD COLUMN provider TEXT NOT NULL DEFAULT 'standard'");
    }
    if (!columns.some(({ name }) => name === 'signing_mode')) {
      db.exec("ALTER TABLE webhook_targets ADD COLUMN signing_mode TEXT NOT NULL DEFAULT 'standard'");
    }
    this.clearExpiredGrokSetups();
    this.schedule();
  }

  close(): void {
    this.abort.abort();
    clearTimeout(this.timer);
  }

  removeProfile(profileId: string): void {
    this.db.prepare('DELETE FROM webhook_grok_setups WHERE profile_id = ?').run(profileId);
    this.db.prepare('DELETE FROM webhook_targets WHERE profile_id = ?').run(profileId);
    if (this.active?.target.profile_id === profileId) this.active.controller.abort();
  }

  revokeKey(profileId: string, ownerKeyId: string): void {
    this.clearGrokSetup(profileId, ownerKeyId);
    this.db.prepare('DELETE FROM webhook_targets WHERE profile_id = ? AND owner_key_id = ?').run(profileId, ownerKeyId);
    if (this.active?.target.profile_id === profileId && this.active.target.owner_key_id === ownerKeyId) this.active.controller.abort();
  }

  publish(profileId: string, event: WebhookEventName, resource: { id?: string }): void {
    const now = Date.now();
    const targets = this.db
      .prepare(`
      SELECT id FROM webhook_targets
      WHERE profile_id = ? AND enabled = 1 AND (expires_at IS NULL OR expires_at > ?)
        AND EXISTS (SELECT 1 FROM json_each(events) WHERE value = ?)
    `)
      .all(profileId, now, event) as { id: string }[];
    for (const target of targets) this.enqueue(target.id, event, resource.id);
  }

  private enqueue(targetId: string, event: DeliveryRow['event'], resourceId?: string): string | null {
    const now = Date.now();
    const at = new Date(now).toISOString();
    const id = `evt_${randomUUID()}`;
    const result = this.db
      .prepare(`
      INSERT INTO webhook_deliveries (id, target_id, event, resource_id, created_at, updated_at, due_at)
      SELECT ?, ?, ?, ?, ?, ?, ?
      WHERE (SELECT count(*) FROM webhook_deliveries WHERE target_id = ? AND state = 'pending') < ?
    `)
      .run(id, targetId, event, resourceId ?? null, at, at, now, targetId, MAX_PENDING);
    if (result.changes === 0) return null;
    this.schedule();
    return id;
  }

  private target(profileId: string, id: string, owner?: string): TargetRow | undefined {
    return this.db
      .prepare('SELECT * FROM webhook_targets WHERE id = ? AND profile_id = ? AND (? IS NULL OR owner_key_id = ?) AND (expires_at IS NULL OR expires_at > ?)')
      .get(id, profileId, owner ?? null, owner ?? null, Date.now()) as unknown as TargetRow | undefined;
  }

  private ensureRoom(profileId: string): void {
    this.db.prepare('DELETE FROM webhook_targets WHERE profile_id = ? AND expires_at <= ?').run(profileId, Date.now());
    const { count } = this.db.prepare('SELECT count(*) AS count FROM webhook_targets WHERE profile_id = ?').get(profileId) as { count: number };
    if (count >= MAX_TARGETS) throw new WebhookError(409, '프로필마다 웹훅을 최대 20개까지 만들 수 있습니다.');
  }

  private summary(row: TargetRow): WebhookSummary {
    const last = this.db.prepare('SELECT * FROM webhook_deliveries WHERE target_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(row.id) as unknown as
      | DeliveryRow
      | undefined;
    return {
      id: row.id,
      name: row.name,
      url: row.url,
      provider: row.provider,
      signingMode: row.signing_mode,
      events: JSON.parse(row.events) as WebhookEventName[],
      enabled: Boolean(row.enabled),
      createdAt: row.created_at,
      lastDelivery: last ? deliveryView(last) : null,
    };
  }

  private clearExpiredGrokSetups(): void {
    this.db.prepare('DELETE FROM webhook_grok_setups WHERE expires_at <= ?').run(Date.now());
  }

  private clearGrokSetup(profileId: string, keyId: string): void {
    this.db.prepare('DELETE FROM webhook_grok_setups WHERE profile_id = ? AND owner_key_id = ?').run(profileId, keyId);
  }

  private grokSetup(profileId: string, keyId: string): GrokSetupRow | undefined {
    return this.db
      .prepare('SELECT id, url, events, secret FROM webhook_grok_setups WHERE profile_id = ? AND owner_key_id = ? AND expires_at > ?')
      .get(profileId, keyId, Date.now()) as GrokSetupRow | undefined;
  }

  async prepareGrok(
    profileId: string,
    keyId: string,
    { url, events, rotateSecret }: { url: string; events?: WebhookEventName[]; rotateSecret?: boolean },
    isAuthorized?: () => boolean,
  ) {
    checkKey(isAuthorized);
    const destination = callbackUrl(url);
    await resolveDestination(destination, AbortSignal.any([this.abort.signal, AbortSignal.timeout(defaultTimeout)]));
    this.abort.signal.throwIfAborted();
    checkKey(isAuthorized);
    this.clearExpiredGrokSetups();
    const target = this.target(profileId, grokTargetId(profileId, keyId), keyId);
    const pending = this.grokSetup(profileId, keyId);
    const selectedEvents = parseEvents(events ?? (target ? JSON.parse(target.events) : ['document.created']));
    const eventList = JSON.stringify(selectedEvents);
    const sameDestination = target?.url === destination.href && target.signing_mode === 'grok-hmac';
    const details = { provider: 'grok' as const, url: destination.href, events: selectedEvents };
    if (!rotateSecret && sameDestination && target.enabled && target.events === eventList && target.verified_at) {
      return { ...details, setupId: null, senderSecret: null, testedAt: new Date(target.verified_at).toISOString() };
    }
    if (!target) this.ensureRoom(profileId);
    if (pending?.url === destination.href && pending.events === eventList && (!rotateSecret || pending.secret !== target?.secret)) {
      return { ...details, setupId: pending.id, senderSecret: pending.secret, testedAt: null };
    }
    const setupId = randomUUID();
    const senderSecret = sameDestination && !rotateSecret ? target.secret : randomBytes(32).toString('hex');
    this.db
      .prepare(`
        INSERT INTO webhook_grok_setups (id, profile_id, owner_key_id, url, events, secret, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(profile_id, owner_key_id) DO UPDATE SET
          id = excluded.id, url = excluded.url, events = excluded.events, secret = excluded.secret, expires_at = excluded.expires_at
      `)
      .run(setupId, profileId, keyId, destination.href, eventList, senderSecret, Date.now() + GROK_SETUP_TTL);
    return { ...details, setupId, senderSecret, testedAt: null };
  }

  async testGrok(profileId: string, keyId: string, setupId: string, isAuthorized?: () => boolean) {
    const currentSetup = () => {
      this.abort.signal.throwIfAborted();
      checkKey(isAuthorized);
      const setup = this.grokSetup(profileId, keyId);
      if (!setup || setup.id !== setupId) throw new WebhookError(404, '확인할 Grok 연결을 찾을 수 없습니다. 연결을 준비해 주세요.');
      return setup;
    };
    const setup = currentSetup();
    const url = callbackUrl(setup.url);
    const deliveryId = `verify_${setupId}`;
    const body = JSON.stringify({ id: deliveryId, type: 'test' });
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(defaultTimeout)]);
    const destination = await resolveDestination(url, signal);
    currentSetup();
    let status: number | null = null;
    try {
      status = (await this.send({ url, destination }, body, grokHeaders(setup.secret, deliveryId, body), signal)).status;
    } catch {
      // Keep the staged entry available for another test when the destination is temporarily unreachable.
    }
    currentSetup();
    if (status === null || status < 200 || status >= 300) return { status, testedAt: null, webhookId: null };

    const id = grokTargetId(profileId, keyId);
    const target = this.target(profileId, id, keyId);
    const now = Date.now();
    const testedAt = new Date(now).toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!target) this.ensureRoom(profileId);
      this.db
        .prepare(`
          INSERT INTO webhook_targets (id, profile_id, owner_key_id, name, url, events, secret, provider, signing_mode, created_at, verified_at)
          VALUES (?, ?, ?, 'Grok Bot', ?, ?, ?, 'grok', 'grok-hmac', ?, ?)
          ON CONFLICT(id) DO UPDATE SET url = excluded.url, events = excluded.events, secret = excluded.secret,
            enabled = 1, signing_mode = 'grok-hmac', verified_at = excluded.verified_at
        `)
        .run(id, profileId, keyId, setup.url, setup.events, setup.secret, testedAt, now);
      if (target?.url !== setup.url) this.db.prepare("DELETE FROM webhook_deliveries WHERE target_id = ? AND state = 'pending'").run(id);
      else {
        this.db
          .prepare(`
            DELETE FROM webhook_deliveries WHERE target_id = ? AND state = 'pending' AND event <> 'webhook.test'
            AND event NOT IN (SELECT value FROM json_each(?))
          `)
          .run(id, setup.events);
      }
      this.db
        .prepare(`
          INSERT INTO webhook_deliveries (id, target_id, event, state, attempts, status, created_at, updated_at, due_at)
          VALUES (?, ?, 'webhook.test', 'delivered', 1, ?, ?, ?, ?)
        `)
        .run(deliveryId, id, status, testedAt, testedAt, now);
      this.clearGrokSetup(profileId, keyId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    if (this.active?.target.id === id) this.active.controller.abort();
    this.schedule();
    return { status, testedAt, webhookId: id };
  }

  async subscribe(
    profileId: string,
    keyId: string,
    event: WebhookEventName,
    value: string,
    secret: string,
    ttlMs?: number | null,
    isAuthorized?: () => boolean,
  ) {
    if (!eventNames.has(event)) throw new WebhookError(400, '지원하지 않는 MCP 이벤트입니다.');
    if (ttlMs != null && (!Number.isSafeInteger(ttlMs) || ttlMs < 0)) throw new WebhookError(400, '유효한 구독 기간을 입력해 주세요.');
    signingKey(secret);
    const url = callbackUrl(value);
    const id = webhookSubscriptionId(profileId, keyId, event, url.href);
    let existing = this.target(profileId, id, keyId);
    let verifiedAt = existing?.verified_at ?? 0;
    if (existing?.secret !== secret || verifiedAt <= Date.now() - VERIFIED_AGE) {
      const challenge = randomUUID();
      const body = JSON.stringify({ type: 'verification', challenge });
      try {
        const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(defaultTimeout)]);
        const destination = await resolveDestination(url, signal);
        const headers = signedHeaders({ id, secret, previous_secret: null, overlap_until: null }, `verify_${randomUUID()}`, body);
        const response = await this.send({ url, destination }, body, headers, signal);
        const returned = Buffer.from(String(JSON.parse(response.body).challenge ?? ''));
        const expected = Buffer.from(challenge);
        if (response.status < 200 || response.status >= 300 || returned.length !== expected.length || !timingSafeEqual(expected, returned)) {
          throw new Error('Verification rejected');
        }
      } catch (err) {
        if (err instanceof WebhookError) throw err;
        throw new WebhookError(502, '웹훅 구독 주소의 확인 요청이 실패했습니다.');
      }
      verifiedAt = Date.now();
    }
    this.abort.signal.throwIfAborted();
    if (isAuthorized && !isAuthorized()) throw new WebhookError(404, '유효한 MCP 연결 키를 찾을 수 없습니다.');
    this.db.prepare('DELETE FROM webhook_targets WHERE id = ? AND expires_at <= ?').run(id, Date.now());
    existing = this.target(profileId, id, keyId);
    if (!existing) this.ensureRoom(profileId);
    const now = Date.now();
    const expiresAt = now + Math.max(60_000, Math.min(ttlMs ?? MAX_TTL, MAX_TTL));
    this.db
      .prepare(`
      INSERT INTO webhook_targets (id, profile_id, owner_key_id, name, url, events, secret, created_at, expires_at, verified_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET secret=excluded.secret, verified_at=excluded.verified_at,
        enabled=1, expires_at=excluded.expires_at,
        previous_secret=CASE WHEN webhook_targets.secret <> excluded.secret THEN webhook_targets.secret ELSE webhook_targets.previous_secret END,
        overlap_until=CASE WHEN webhook_targets.secret <> excluded.secret THEN ? ELSE webhook_targets.overlap_until END
    `)
      .run(
        id,
        profileId,
        keyId,
        `MCP · ${event}`,
        url.href,
        JSON.stringify([event]),
        secret,
        new Date(now).toISOString(),
        expiresAt,
        verifiedAt,
        now + SECRET_OVERLAP,
      );
    this.schedule();
    return { id, refreshBefore: new Date(expiresAt).toISOString(), cursor: null, truncated: false } as const;
  }

  unsubscribe(profileId: string, keyId: string, id: string): void {
    const removed = this.db.prepare('DELETE FROM webhook_targets WHERE profile_id = ? AND owner_key_id = ? AND id = ?').run(profileId, keyId, id);
    if (removed.changes && id === grokTargetId(profileId, keyId)) this.clearGrokSetup(profileId, keyId);
    if (removed.changes && this.active?.target.id === id) this.active.controller.abort();
  }

  management(profileId: string, ownerKeyId?: string, isAuthorized?: () => boolean): Hono {
    const app = new Hono();
    app.use('*', bodyLimit({ maxSize: 8192 }));
    app.use('*', async (c, next) => {
      c.header('Cache-Control', 'no-store');
      if (
        (c.req.method === 'PATCH' || (c.req.method === 'POST' && c.req.path === '/')) &&
        c.req.header('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json'
      ) {
        return c.json({ error: 'JSON 요청이 필요합니다.' }, 415);
      }
      await next();
    });
    app.onError((err, c) => {
      if (err instanceof WebhookError) return c.json({ error: err.message }, err.status);
      console.error('[webhooks]', err.name);
      return c.json({ error: '웹훅 설정을 처리하지 못했습니다.' }, 500);
    });
    const checkAuthorized = () => {
      if (isAuthorized && !isAuthorized()) throw new WebhookError(404, '유효한 MCP 연결 키를 찾을 수 없습니다.');
    };
    const rowFor = (id: string) => {
      checkAuthorized();
      const row = this.target(profileId, id, ownerKeyId);
      if (!row) throw new WebhookError(404, '웹훅을 찾을 수 없습니다.');
      return row;
    };
    app.get('/', (c) => {
      checkAuthorized();
      const rows = this.db
        .prepare(`
        SELECT * FROM webhook_targets WHERE profile_id = ? AND (? IS NULL OR owner_key_id = ?)
        AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC, id
      `)
        .all(profileId, ownerKeyId ?? null, ownerKeyId ?? null, Date.now()) as unknown as TargetRow[];
      return c.json(rows.map((row) => this.summary(row)));
    });

    app.post('/', async (c) => {
      const body = await c.req.json().catch(() => null);
      const name = parseName(body?.name);
      const events = parseEvents(body?.events);
      const url = callbackUrl(body?.url);
      const provider = parseProvider(body?.provider);
      const signingMode = parseSigningMode(provider, body?.signingMode);
      const secret = provider === 'standard' ? `whsec_${randomBytes(32).toString('base64')}` : parseProviderSecret(body?.secret);
      await resolveDestination(url, AbortSignal.timeout(defaultTimeout));
      checkAuthorized();
      this.ensureRoom(profileId);
      const id = randomUUID();
      this.db
        .prepare(`
        INSERT INTO webhook_targets (id, profile_id, owner_key_id, name, url, events, secret, provider, signing_mode, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
        .run(id, profileId, ownerKeyId ?? null, name, url.href, JSON.stringify(events), secret, provider, signingMode, new Date().toISOString());
      return c.json({ webhook: this.summary(rowFor(id)), ...(provider === 'standard' && { secret }) }, 201);
    });

    app.patch('/:id', async (c) => {
      const body = await c.req.json().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new WebhookError(400, '웹훅 설정을 입력해 주세요.');
      const { id } = c.req.param();
      let row = rowFor(id);
      const settingsChanged = body.url !== undefined || body.events !== undefined || body.secret !== undefined || body.signingMode !== undefined;
      const automaticGrok = row.owner_key_id && id === grokTargetId(profileId, row.owner_key_id);
      if (body.provider !== undefined && parseProvider(body.provider) !== row.provider) {
        throw new WebhookError(400, '다른 제공자를 이용하려면 새 웹훅을 추가해 주세요.');
      }
      if (row.expires_at !== null && settingsChanged) {
        throw new WebhookError(409, 'MCP 구독의 주소, 이벤트, 서명 키는 클라이언트에서 다시 구독해 변경해 주세요.');
      }
      if (automaticGrok && settingsChanged) throw new WebhookError(409, '자동 연결의 주소, 이벤트와 키는 MCP에서 Grok 연결을 다시 준비해 변경해 주세요.');
      const url = body.url === undefined ? null : callbackUrl(body.url);
      if (url && url.href !== row.url) await resolveDestination(url, AbortSignal.timeout(defaultTimeout));
      row = rowFor(id);
      const name = body.name === undefined ? row.name : parseName(body.name);
      const events = body.events === undefined ? row.events : JSON.stringify(parseEvents(body.events));
      const signingMode = body.signingMode === undefined ? row.signing_mode : parseSigningMode(row.provider, body.signingMode);
      if (body.secret !== undefined && row.provider === 'standard') throw new WebhookError(400, '표준 웹훅 키는 새 웹훅을 추가해 발급해 주세요.');
      const secret = body.secret === undefined ? row.secret : parseProviderSecret(body.secret);
      if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new WebhookError(400, '웹훅 활성화 값을 확인해 주세요.');
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db
          .prepare('UPDATE webhook_targets SET url = ?, name = ?, events = ?, enabled = ?, secret = ?, signing_mode = ? WHERE id = ?')
          .run(url?.href ?? row.url, name, events, body.enabled === undefined ? row.enabled : Number(body.enabled), secret, signingMode, id);
        if (url && url.href !== row.url) this.db.prepare("DELETE FROM webhook_deliveries WHERE target_id = ? AND state = 'pending'").run(id);
        if (body.events !== undefined)
          this.db
            .prepare(`
          DELETE FROM webhook_deliveries WHERE target_id = ? AND state = 'pending' AND event <> 'webhook.test'
          AND event NOT IN (SELECT value FROM json_each(?))
        `)
            .run(id, events);
        if (automaticGrok && row.owner_key_id && body.enabled !== undefined) {
          this.clearGrokSetup(profileId, row.owner_key_id);
        }
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
      if (this.active?.target.id === id) {
        const activeEvent = this.active.delivery.event;
        if (
          body.enabled === false ||
          (url && url.href !== row.url) ||
          secret !== row.secret ||
          signingMode !== row.signing_mode ||
          (activeEvent !== 'webhook.test' && !(JSON.parse(events) as WebhookEventName[]).includes(activeEvent))
        )
          this.active.controller.abort();
      }
      this.schedule();
      return c.json(this.summary(rowFor(id)));
    });

    app.delete('/:id', (c) => {
      const row = rowFor(c.req.param('id'));
      this.db.prepare('DELETE FROM webhook_targets WHERE id = ?').run(row.id);
      if (row.owner_key_id && row.id === grokTargetId(profileId, row.owner_key_id)) this.clearGrokSetup(profileId, row.owner_key_id);
      if (this.active?.target.id === row.id) this.active.controller.abort();
      return c.body(null, 204);
    });

    app.post('/:id/test', (c) => {
      const row = rowFor(c.req.param('id'));
      if (!row.enabled || (row.expires_at !== null && row.expires_at <= Date.now())) throw new WebhookError(409, '웹훅을 먼저 활성화해 주세요.');
      const id = this.enqueue(row.id, 'webhook.test');
      if (!id) throw new WebhookError(409, '웹훅 전송 대기열이 가득 찼습니다.');
      return c.json({ id }, 202);
    });

    app.get('/:id/deliveries', (c) => {
      const row = rowFor(c.req.param('id'));
      const deliveries = this.db
        .prepare('SELECT * FROM webhook_deliveries WHERE target_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
        .all(row.id, MAX_HISTORY) as unknown as DeliveryRow[];
      return c.json(deliveries.map(deliveryView));
    });

    app.post('/:id/deliveries/:deliveryId/retry', (c) => {
      const row = rowFor(c.req.param('id'));
      if (!row.enabled || (row.expires_at !== null && row.expires_at <= Date.now())) throw new WebhookError(409, '웹훅을 먼저 활성화해 주세요.');
      const id = c.req.param('deliveryId');
      const delivery = this.db.prepare('SELECT * FROM webhook_deliveries WHERE target_id = ? AND id = ?').get(row.id, id) as unknown as DeliveryRow | undefined;
      if (!delivery) throw new WebhookError(404, '전송 기록을 찾을 수 없습니다.');
      if (delivery.state !== 'failed') throw new WebhookError(409, '실패한 전송만 다시 시도할 수 있습니다.');
      if (delivery.event !== 'webhook.test' && !(JSON.parse(row.events) as WebhookEventName[]).includes(delivery.event)) {
        throw new WebhookError(409, '이 웹훅이 해당 이벤트를 구독하지 않습니다.');
      }
      const now = Date.now();
      const result = this.db
        .prepare(`
        UPDATE webhook_deliveries SET state = 'pending', attempts = 0, updated_at = ?, due_at = ?, status = NULL
        WHERE id = ? AND (SELECT count(*) FROM webhook_deliveries WHERE target_id = ? AND state = 'pending') < ?
      `)
        .run(new Date(now).toISOString(), now, id, row.id, MAX_PENDING);
      if (result.changes === 0) throw new WebhookError(409, '웹훅 전송 대기열이 가득 찼습니다.');
      this.schedule();
      return c.json({ id }, 202);
    });
    return app;
  }

  private schedule(): void {
    if (this.abort.signal.aborted || this.running) return;
    clearTimeout(this.timer);
    const { due } = this.db
      .prepare(`
      SELECT min(d.due_at) AS due FROM webhook_deliveries d
      JOIN webhook_targets t ON t.id = d.target_id
      WHERE d.state = 'pending' AND t.enabled = 1 AND (t.expires_at IS NULL OR t.expires_at > ?)
    `)
      .get(Date.now()) as { due: number | null };
    if (due === null) return;
    this.timer = setTimeout(() => void this.deliverNext().catch((err: Error) => console.error('[webhook-delivery]', err.name)), Math.max(0, due - Date.now()));
    this.timer.unref();
  }

  private async deliverNext(): Promise<void> {
    if (this.abort.signal.aborted) return;
    this.running = true;
    try {
      const next = this.db
        .prepare(`
        SELECT d.* FROM webhook_deliveries d JOIN webhook_targets t ON t.id = d.target_id
        WHERE state = 'pending' AND due_at <= ? AND t.enabled = 1 AND (t.expires_at IS NULL OR t.expires_at > ?)
        ORDER BY due_at, d.rowid LIMIT 1
      `)
        .get(Date.now(), Date.now()) as unknown as DeliveryRow | undefined;
      if (!next) return;
      const target = this.db.prepare('SELECT * FROM webhook_targets WHERE id = ?').get(next.target_id) as unknown as TargetRow;
      const controller = new AbortController();
      this.active = { target, controller, delivery: next };
      let status: number | null = null;
      let retry = true;
      try {
        const url = callbackUrl(target.url);
        const signal = AbortSignal.any([this.abort.signal, controller.signal, AbortSignal.timeout(defaultTimeout)]);
        const destination = await resolveDestination(url, signal);
        const live = this.target(target.profile_id, target.id);
        if (!live?.enabled || live.url !== target.url || (live.expires_at !== null && live.expires_at <= Date.now())) return;
        if (!this.db.prepare("SELECT 1 FROM webhook_deliveries WHERE id = ? AND state = 'pending'").get(next.id)) return;
        const { body, headers } = deliveryRequest(live, next);
        status = (await this.send({ url, destination }, body, headers, signal)).status;
        retry = status === 408 || status === 425 || status === 429 || status >= 500;
      } catch (err) {
        if (err instanceof WebhookError) retry = err.status === 502;
      }
      if (this.abort.signal.aborted || controller.signal.aborted) return;
      const attempts = next.attempts + 1;
      const now = Date.now();
      const delivered = status !== null && status >= 200 && status < 300;
      const delay = retry ? RETRY_DELAYS[attempts - 1] : undefined;
      const state = delivered ? 'delivered' : delay === undefined ? 'failed' : 'pending';
      this.db
        .prepare('UPDATE webhook_deliveries SET state = ?, attempts = ?, status = ?, due_at = ?, updated_at = ? WHERE id = ?')
        .run(state, attempts, status, now + (delay ?? 0), new Date(now).toISOString(), next.id);
      this.db
        .prepare(`
        DELETE FROM webhook_deliveries WHERE id IN (
          SELECT id FROM webhook_deliveries WHERE target_id = ? AND state <> 'pending'
          ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?
        )
      `)
        .run(target.id, MAX_HISTORY);
    } finally {
      this.active = null;
      this.running = false;
      this.schedule();
    }
  }
}
