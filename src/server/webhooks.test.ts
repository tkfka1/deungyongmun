import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { DeliverySummary, WebhookSummary } from '../shared/integrations.js';
import { WebhookService } from './webhooks.js';

type Init = ConstructorParameters<typeof WebhookService>[1];
const webhookUrl = 'http://192.168.17.4:8765/callback';

function testDatabase() {
  const db = new DatabaseSync(':memory:');
  db.exec("PRAGMA foreign_keys = ON; CREATE TABLE profiles (id TEXT PRIMARY KEY); INSERT INTO profiles VALUES ('default'), ('other');");
  return db;
}

async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
  const limit = Date.now() + 3000;
  for (;;) {
    const result = await read();
    if (result !== undefined) return result;
    if (Date.now() > limit) assert.fail('Webhook result did not arrive');
    await wait(10);
  }
}

function post(body?: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) };
}

function verifySignature(key: string, content: string, headers: Record<string, string>) {
  const expected = createHmac('sha256', Buffer.from(key.slice(6), 'base64'))
    .update(`${headers['webhook-id']}.${headers['webhook-timestamp']}.${content}`)
    .digest('base64');
  assert.ok(headers['webhook-signature']?.split(' ').includes(`v1,${expected}`));
}

test('webhook configuration rejects non-network targets and keeps delivery data within the profile', async () => {
  const db = testDatabase();
  const deliveries: { body: string; headers: Record<string, string> }[] = [];
  const send: Init = async ({ destination, url }, body, headers) => {
    assert.equal(destination.address, '192.168.17.4');
    assert.equal(url.href, webhookUrl);
    deliveries.push({ body, headers });
    return { status: 204, body: '' };
  };
  const service = new WebhookService(db, send);
  try {
    const app = service.management('default');
    const other = service.management('other');
    const base = { name: '문서 변경', events: ['document.created'] };
    for (const url of [
      'file:///etc/passwd',
      'http://127.0.0.1',
      'http://0177.0000.0000.0001',
      'http://169.254.169.254',
      'http://[::ffff:7f00:1]',
      'http://[fd00:ec2::254]',
      'http://localhost',
      'http://1.1.1.1',
    ]) {
      assert.equal((await app.request('/', post({ ...base, url }))).status, 400);
    }
    assert.equal((await app.request('/', { method: 'POST', body: JSON.stringify({ ...base, url: webhookUrl }) })).status, 415);
    const res = await app.request('/', post({ ...base, url: webhookUrl }));
    assert.equal(res.status, 201);
    const { webhook, secret } = (await res.json()) as { webhook: WebhookSummary; secret: string };
    assert.match(secret, /^whsec_/);
    const list = await (await app.request('/')).text();
    assert.ok(!list.includes(secret));
    assert.deepEqual(await (await other.request('/')).json(), []);
    assert.equal((await other.request(`/${webhook.id}/test`, post())).status, 404);
    service.publish('other', 'document.created', { id: 'outside' });
    service.publish('default', 'document.updated', { id: 'not-subscribed' });
    service.publish('default', 'document.created', { id: 'doc-1' });
    const delivered = await until(async () => {
      const [entry] = (await (await app.request(`/${webhook.id}/deliveries`)).json()) as DeliverySummary[];
      return entry?.state === 'delivered' ? entry : undefined;
    });
    assert.equal(delivered.attempts, 1);
    assert.equal(delivered.status, 204);
    assert.equal(deliveries.length, 1);
    assert.deepEqual(JSON.parse(deliveries[0]!.body), { type: 'document.created', timestamp: delivered.createdAt, data: { id: 'doc-1' } });
    assert.equal(deliveries[0]!.headers['webhook-id'], delivered.id);
    verifySignature(secret, deliveries[0]!.body, deliveries[0]!.headers);
  } finally {
    service.close();
    db.close();
  }
});

test('failed delivery survives restart and retries with the same event ID', async () => {
  const db = testDatabase();
  const ids: string[] = [];
  let status = 503;
  const send: Init = async (_target, _body, headers) => {
    ids.push(headers['webhook-id']!);
    return { status, body: '' };
  };
  let service = new WebhookService(db, send);
  try {
    const app = service.management('default');
    const res = await app.request('/', post({ name: '복구 검증', events: ['career.updated'], url: webhookUrl }));
    assert.equal(res.status, 201);
    const { webhook } = (await res.json()) as { webhook: WebhookSummary };
    const delivery = await app.request(`/${webhook.id}/test`, post());
    assert.equal(delivery.status, 202);
    const { id } = (await delivery.json()) as { id: string };
    const path = `/${webhook.id}/deliveries`;
    await until(async () => {
      const [item] = (await (await app.request(path)).json()) as DeliverySummary[];
      return item?.attempts === 1 ? item : undefined;
    });
    service.close();
    db.prepare('UPDATE webhook_deliveries SET due_at = 0 WHERE id = ?').run(id);
    status = 204;
    service = new WebhookService(db, send);
    const secondApp = service.management('default');
    const resumed = await until(async () => {
      const [item] = (await (await secondApp.request(path)).json()) as DeliverySummary[];
      return item?.state === 'delivered' ? item : undefined;
    });
    assert.equal(resumed.attempts, 2);
    assert.deepEqual(ids, [id, id]);
  } finally {
    service.close();
    db.close();
  }
});

test('MCP subscriptions verify ownership, use the events payload and can be revoked by key', async () => {
  const db = testDatabase();
  const deliveries: { body: string; headers: Record<string, string> }[] = [];
  const key = `whsec_${randomBytes(32).toString('base64')}`;
  const send: Init = async (_target, body, headers) => {
    verifySignature(key, body, headers);
    if (JSON.parse(body).type === 'verification') return { status: 200, body };
    deliveries.push({ body, headers });
    return { status: 204, body: '' };
  };
  const service = new WebhookService(db, send);
  try {
    await assert.rejects(() => service.subscribe('default', 'revoked-key', 'job.created', webhookUrl, key, null, () => false), /MCP 연결 키/);
    const subscription = await service.subscribe('default', 'key-a', 'job.created', webhookUrl, key, null);
    const owner = service.management('default', 'key-a');
    const nonOwner = service.management('default', 'key-b');
    assert.equal(((await (await owner.request('/')).json()) as WebhookSummary[])[0]?.id, subscription.id);
    assert.deepEqual(await (await nonOwner.request('/')).json(), []);
    assert.equal((await nonOwner.request(`/${subscription.id}/test`, post())).status, 404);
    service.publish('default', 'job.created', { id: 'job-1' });
    const delivered = await until(async () => {
      const [entry] = (await (await owner.request(`/${subscription.id}/deliveries`)).json()) as DeliverySummary[];
      return entry?.state === 'delivered' ? entry : undefined;
    });
    assert.deepEqual(JSON.parse(deliveries[0]!.body), {
      eventId: delivered.id,
      name: 'job.created',
      timestamp: delivered.createdAt,
      data: { id: 'job-1' },
      cursor: null,
    });
    assert.equal(deliveries[0]!.headers['X-MCP-Subscription-Id'], subscription.id);
    service.revokeKey('default', 'key-a');
    assert.deepEqual(await (await owner.request('/')).json(), []);
  } finally {
    service.close();
    db.close();
  }
});

test('Paseo Hub and Grok Bot use trigger credentials and a minimal native payload', async () => {
  const db = testDatabase();
  const deliveries: { body: string; headers: Record<string, string> }[] = [];
  const send: Init = async (_target, body, headers) => {
    deliveries.push({ body, headers });
    return { status: 204, body: '' };
  };
  const service = new WebhookService(db, send);
  try {
    let authorized = true;
    const app = service.management('default', 'client', () => authorized);
    const other = service.management('default', 'other');
    const base = { name: '실제 알림', events: ['job.created'], url: webhookUrl };
    assert.equal((await app.request('/', post({ ...base, provider: 'paseo' }))).status, 400);
    assert.equal((await app.request('/', post({ ...base, provider: 'paseo', secret: 'test', signingMode: 'grok-hmac' }))).status, 400);
    assert.equal((await app.request('/', post({ ...base, provider: 'grok', secret: 'invalid\r\nheader' }))).status, 400);
    const added = await app.request('/', post({ ...base, provider: 'paseo', secret: 'paseo-credential' }));
    assert.equal(added.status, 201);
    const result = (await added.json()) as { webhook: WebhookSummary; secret?: string };
    assert.equal(result.secret, undefined);
    assert.equal(result.webhook.provider, 'paseo');
    assert.equal(result.webhook.signingMode, 'bearer');
    const metrics = `/${result.webhook.id}/deliveries`;
    const triggerFromOtherKey = await other.request(`/${result.webhook.id}/test`, post());
    assert.equal(triggerFromOtherKey.status, 404);
    const trigger = await app.request(`/${result.webhook.id}/test`, post());
    assert.equal(trigger.status, 202);
    const { id } = (await trigger.json()) as { id: string };
    await until(async () => {
      const [entry] = (await (await app.request(metrics)).json()) as DeliverySummary[];
      return entry?.state === 'delivered' ? entry : undefined;
    });
    assert.deepEqual(deliveries.shift(), {
      body: JSON.stringify({ id, type: 'test' }),
      headers: { Authorization: 'Bearer paseo-credential', 'Idempotency-Key': id },
    });

    const grok = await app.request('/', post({ ...base, provider: 'grok', secret: 'grok-credential' }));
    assert.equal(grok.status, 201);
    const { webhook: grokTarget } = (await grok.json()) as { webhook: WebhookSummary };
    assert.equal(grokTarget.signingMode, 'bearer');
    const patch = await app.request(`/${grokTarget.id}`, {
      ...post({ secret: 'updated-grok-key', signingMode: 'grok-hmac' }),
      method: 'PATCH',
    });
    assert.equal(patch.status, 200);
    assert.equal(((await patch.json()) as WebhookSummary).signingMode, 'grok-hmac');
    service.publish('default', 'job.created', { id: 'job-1' });
    const delivered = await until(async () => {
      const [entry] = (await (await app.request(`/${grokTarget.id}/deliveries`)).json()) as DeliverySummary[];
      return entry?.state === 'delivered' ? entry : undefined;
    });
    const grokDelivery = deliveries.find(({ headers }) => headers['X-Grokbot-Signature']);
    assert.equal(grokDelivery?.body, JSON.stringify({ id: 'job-1', type: 'job.created' }));
    assert.equal(grokDelivery?.headers['Idempotency-Key'], delivered.id);
    const signature = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(grokDelivery?.headers['X-Grokbot-Signature'] ?? '');
    assert.ok(signature);
    assert.equal(signature[2], createHmac('sha256', 'updated-grok-key').update(`${signature[1]}.${grokDelivery?.body}`).digest('hex'));
    const listed = await (await app.request('/')).text();
    assert.ok(!listed.includes('paseo-credential') && !listed.includes('updated-grok-key'));
    authorized = false;
    assert.equal((await app.request('/', post({ ...base, provider: 'paseo', secret: 'unreachable' }))).status, 404);
  } finally {
    service.close();
    db.close();
  }
});

test('the original target schema retains existing standard webhook authentication on upgrade', async () => {
  const db = testDatabase();
  db.exec(`
    CREATE TABLE webhook_targets (
      id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      owner_key_id TEXT,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      events TEXT NOT NULL,
      secret TEXT NOT NULL,
      previous_secret TEXT,
      overlap_until INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      expires_at INTEGER,
      verified_at INTEGER
    );
  `);
  const key = `whsec_${randomBytes(32).toString('base64')}`;
  db.prepare("INSERT INTO webhook_targets (id, profile_id, name, url, events, secret, created_at) VALUES ('original', 'default', 'Original', ?, ?, ?, ?)").run(
    webhookUrl,
    '["job.created"]',
    key,
    new Date().toISOString(),
  );
  const received: { body: string; headers: Record<string, string> }[] = [];
  const service = new WebhookService(db, async (_target, body, headers) => {
    received.push({ body, headers });
    return { status: 204, body: '' };
  });
  try {
    const app = service.management('default');
    const [webhook] = (await (await app.request('/')).json()) as WebhookSummary[];
    assert.equal(webhook?.provider, 'standard');
    assert.equal(webhook.signingMode, 'standard');
    service.publish('default', 'job.created', { id: 'job-1' });
    const sent = await until(async () => received[0]);
    verifySignature(key, sent.body, sent.headers);
    assert.equal(JSON.parse(sent.body).type, 'job.created');
  } finally {
    service.close();
    db.close();
  }
});

test('automatic Grok setup verifies the sender secret and stages replacements without interrupting the current hook', async () => {
  const db = testDatabase();
  const records: { url: string; body: string; headers: Record<string, string> }[] = [];
  const firstUrl = webhookUrl;
  const replacementUrl = 'http://192.168.17.5:8765/callback';
  let replacementStatus = 401;
  const service = new WebhookService(db, async ({ url }, body, headers) => {
    records.push({ url: url.href, body, headers });
    return { status: url.href === replacementUrl ? replacementStatus : 204, body: '' };
  });
  const verify = (key: string, record: (typeof records)[number]) => {
    const signed = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(record.headers['X-Grokbot-Signature'] ?? '');
    assert.ok(signed);
    assert.equal(signed[2], createHmac('sha256', key).update(`${signed[1]}.${record.body}`).digest('hex'));
    assert.ok(record.headers['Idempotency-Key']);
    assert.equal(record.headers.Authorization, undefined);
  };
  try {
    const profile = service.management('default');
    const scope = 'client';
    const first = await service.prepareGrok('default', scope, { url: firstUrl, events: ['job.created'] });
    assert.ok(first.setupId && first.senderSecret);
    assert.equal(first.testedAt, null);
    assert.deepEqual(await (await profile.request('/')).json(), []);
    assert.deepEqual(await service.prepareGrok('default', scope, { url: firstUrl, events: ['job.created'] }), first);
    await assert.rejects(() => service.testGrok('default', 'other-key', first.setupId), /Grok 연결/);
    await assert.rejects(() => service.testGrok('other', scope, first.setupId), /Grok 연결/);
    const verified = await service.testGrok('default', scope, first.setupId);
    assert.equal(verified.status, 204);
    assert.ok(verified.webhookId && verified.testedAt);
    const webhookId = verified.webhookId;
    const test = records.at(-1)!;
    assert.equal(test.url, firstUrl);
    assert.deepEqual(JSON.parse(test.body), { id: test.headers['Idempotency-Key'], type: 'test' });
    verify(first.senderSecret, test);
    const active = await service.prepareGrok('default', scope, { url: firstUrl });
    assert.deepEqual(active, {
      provider: 'grok',
      url: firstUrl,
      events: ['job.created'],
      setupId: null,
      senderSecret: null,
      testedAt: verified.testedAt,
    });

    const staged = await service.prepareGrok('default', scope, { url: replacementUrl, events: ['document.created'] });
    assert.ok(staged.setupId && staged.senderSecret);
    assert.notEqual(staged.senderSecret, first.senderSecret);
    assert.deepEqual(await service.testGrok('default', scope, staged.setupId), { status: 401, testedAt: null, webhookId: null });
    const settings = (await (await profile.request('/')).json()) as WebhookSummary[];
    assert.equal(settings[0]?.url, firstUrl);
    assert.ok(!JSON.stringify(settings).includes(staged.senderSecret));
    assert.equal((await profile.request(`/${webhookId}`, { ...post({ url: replacementUrl }), method: 'PATCH' })).status, 409);

    service.publish('default', 'job.created', { id: 'old-destination' });
    const oldDelivery = await until(async () => records.find((record) => JSON.parse(record.body).id === 'old-destination'));
    assert.equal(oldDelivery.url, firstUrl);
    verify(first.senderSecret, oldDelivery);
    replacementStatus = 204;
    const replaced = await service.testGrok('default', scope, staged.setupId);
    assert.equal(replaced.webhookId, webhookId);
    const replacementTest = records.at(-1)!;
    assert.equal(replacementTest.url, replacementUrl);
    verify(staged.senderSecret, replacementTest);
    service.publish('default', 'document.created', { id: 'new-destination' });
    const newDelivery = await until(async () => records.find((record) => JSON.parse(record.body).id === 'new-destination'));
    assert.equal(newDelivery.url, replacementUrl);
    verify(staged.senderSecret, newDelivery);
  } finally {
    service.close();
    db.close();
  }
});

test('automatic Grok setup rejects stale, expired and revoked preparations', async () => {
  const db = testDatabase();
  let authorized = true;
  const service = new WebhookService(db, async () => {
    authorized = false;
    return { status: 204, body: '' };
  });
  try {
    const outOfDate = await service.prepareGrok('default', 'client', { url: webhookUrl });
    const current = await service.prepareGrok('default', 'client', { url: webhookUrl, events: ['job.created'] });
    assert.ok(outOfDate.setupId && current.setupId);
    assert.notEqual(outOfDate.setupId, current.setupId);
    await assert.rejects(() => service.testGrok('default', 'client', outOfDate.setupId), /Grok 연결/);
    db.prepare('UPDATE webhook_grok_setups SET expires_at = 0 WHERE id = ?').run(current.setupId);
    await assert.rejects(() => service.testGrok('default', 'client', current.setupId), /Grok 연결/);

    const revoked = await service.prepareGrok('default', 'client', { url: webhookUrl }, () => authorized);
    assert.ok(revoked.setupId);
    await assert.rejects(() => service.testGrok('default', 'client', revoked.setupId, () => authorized), /MCP 연결 키/);
    const profile = service.management('default');
    assert.deepEqual(await (await profile.request('/')).json(), []);
    service.revokeKey('default', 'client');
    await assert.rejects(() => service.testGrok('default', 'client', revoked.setupId), /Grok 연결/);
  } finally {
    service.close();
    db.close();
  }
});
