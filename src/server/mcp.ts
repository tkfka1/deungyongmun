import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { WEBHOOK_EVENTS, WEBHOOK_EVENT_LABELS, type McpKeySummary } from '../shared/integrations.js';
import { authMiddleware } from './auth.js';
import { webhookSubscriptionId, WebhookError, type WebhookService } from './webhooks.js';
import { profileGraph } from './career/graph.js';
import type { Store } from './db.js';
import { JobsRepo } from './jobs/repo.js';
import { registerNotificationTools } from './mcp-notifications.js';

const digest = (key: string) => createHash('sha256').update(key).digest('hex');

interface McpOAuth {
  origin: string;
  authenticate(token: string): { profile_id: string; id: string } | undefined;
}

export function mcpRoutes(db: DatabaseSync, storeFor: (id: string) => Store, webhooks: WebhookService, bindHost: string, oauth?: McpOAuth) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_keys (
      profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
      digest TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mcp_connections (
      id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      digest TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      UNIQUE(profile_id, name)
    );
  `);

  const remote = new Hono();
  remote.use('*', authMiddleware({ bindHost, account: null }));
  remote.use('*', bodyLimit({ maxSize: 64 * 1024 }));
  remote.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    const origin = c.req.header('Origin');
    const url = new URL(c.req.url);
    if (c.req.header('X-Forwarded-Proto') === 'https') url.protocol = 'https:';
    if (origin !== undefined && origin !== url.origin) return c.body(null, 403);
    await next();
  });
  remote.all('/', async (c) => {
    const token = /^Bearer ([A-Za-z0-9_-]{20,128})$/i.exec(c.req.header('Authorization') ?? '')?.[1];
    const hashed = token?.startsWith('dym_mcp_') ? digest(token) : null;
    const inboundUrl = new URL(c.req.url);
    if (c.req.header('X-Forwarded-Proto') === 'https') inboundUrl.protocol = 'https:';
    const oauthHere = oauth && inboundUrl.origin === oauth.origin ? oauth : undefined;
    const findKey = () =>
      hashed &&
      (db
        .prepare(`
      SELECT profile_id, id FROM mcp_connections WHERE digest = ?
      UNION ALL
      SELECT profile_id, 'legacy' AS id FROM mcp_keys WHERE digest = ?
      LIMIT 1
    `)
        .get(hashed, hashed) as { profile_id: string; id: string } | undefined);
    const identify = () => findKey() || (token ? oauthHere?.authenticate(token) : undefined);
    const profile = identify();
    if (!profile) {
      const challenge = oauthHere
        ? `Bearer realm="Deungyongmun", resource_metadata="${oauthHere.origin}/.well-known/oauth-protected-resource/mcp"`
        : 'Bearer realm="Deungyongmun"';
      return c.json({ error: 'MCP 인증이 필요합니다.' }, 401, { 'WWW-Authenticate': challenge });
    }
    if (c.req.method !== 'POST') return c.body(null, 405, { Allow: 'POST' });

    const store = storeFor(profile.profile_id);
    const jobs = new JobsRepo(store.db);
    const server = new McpServer({ name: 'deungyongmun', version: '0.1.0' });
    const output = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
    const missing = (message: string) => ({ ...output({ error: message }), isError: true as const });
    const annotations = { readOnlyHint: true, openWorldHint: false };
    const id = z.string().min(1).max(128);
    const page = { offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(50).default(20) };
    server.registerTool('list_resumes', { description: '현재 프로필의 이력서 목록을 조회합니다.', inputSchema: page, annotations }, ({ offset, limit }) =>
      output(store.listResumes().slice(offset, offset + limit)),
    );
    server.registerTool('get_resume', { description: '현재 프로필의 이력서 내용을 조회합니다.', inputSchema: { id }, annotations }, ({ id }) => {
      const resume = store.getResume(id);
      return resume ? output(resume) : missing('이력서를 찾을 수 없습니다.');
    });
    server.registerTool('list_jobs', { description: '현재 프로필에 저장된 공고 목록을 조회합니다.', inputSchema: page, annotations }, ({ offset, limit }) =>
      output(
        jobs
          .list({ status: 'all', sort: 'recent' })
          .slice(offset, offset + limit)
          .map(({ id, title, company, status }) => ({ id, title, company, status })),
      ),
    );
    server.registerTool('get_job', { description: '현재 프로필의 공고 내용과 요건을 조회합니다.', inputSchema: { id }, annotations }, ({ id }) => {
      const job = jobs.get(id);
      return job ? output(job) : missing('공고를 찾을 수 없습니다.');
    });
    server.registerTool('get_career', { description: '현재 프로필의 경력 기록과 항목 간 관계를 조회합니다.', annotations }, () =>
      output(profileGraph(store.path)),
    );

    server.registerTool('list_applications', { description: '현재 프로필의 지원 현황을 조회합니다.', inputSchema: page, annotations }, ({ offset, limit }) =>
      output(jobs.listApplications().slice(offset, offset + limit)),
    );
    server.registerTool('get_application', { description: '현재 프로필의 지원 기록을 조회합니다.', inputSchema: { id }, annotations }, ({ id }) => {
      const record = jobs.getApplication(id);
      return record ? output(record) : missing('지원 기록을 찾을 수 없습니다.');
    });
    server.server.registerCapabilities({ events: {} } as Parameters<typeof server.server.registerCapabilities>[0]);
    server.server.setRequestHandler(z.object({ method: z.literal('events/list') }), async () => ({
      events: WEBHOOK_EVENTS.map((name) => ({
        name,
        description: WEBHOOK_EVENT_LABELS[name],
        delivery: ['webhook'],
        inputSchema: { type: 'object', additionalProperties: false },
        payloadSchema: { type: 'object', properties: { id: { type: 'string' } }, additionalProperties: false },
      })),
    }));
    server.server.setRequestHandler(
      z.object({
        method: z.literal('events/subscribe'),
        params: z.object({
          name: z.enum(WEBHOOK_EVENTS),
          arguments: z.strictObject({}).optional(),
          ttlMs: z.number().int().nonnegative().nullable().optional(),
          cursor: z.null().optional(),
          delivery: z.object({ mode: z.literal('webhook'), url: z.string().max(2048), secret: z.string().max(128) }),
        }),
      }),
      async ({ params }) => {
        try {
          return await webhooks.subscribe(
            profile.profile_id,
            profile.id,
            params.name,
            params.delivery.url,
            params.delivery.secret,
            params.ttlMs,
            () => identify()?.id === profile.id,
          );
        } catch (error) {
          if (error instanceof WebhookError) throw new McpError(error.status === 400 ? ErrorCode.InvalidParams : -32015, error.message);
          throw error;
        }
      },
    );
    server.server.setRequestHandler(
      z.object({
        method: z.literal('events/unsubscribe'),
        params: z.union([
          z.object({ id }),
          z.object({ name: z.enum(WEBHOOK_EVENTS), delivery: z.object({ mode: z.literal('webhook'), url: z.url().max(2048) }) }),
        ]),
      }),
      async ({ params }) => {
        const subscriptionId =
          'id' in params ? params.id : webhookSubscriptionId(profile.profile_id, profile.id, params.name, new URL(params.delivery.url).href);
        webhooks.unsubscribe(profile.profile_id, profile.id, subscriptionId);
        return {};
      },
    );

    registerNotificationTools(
      server,
      webhooks.management(profile.profile_id, profile.id, () => identify()?.id === profile.id),
      {
        prepareGrok: (input) => webhooks.prepareGrok(profile.profile_id, profile.id, input, () => identify()?.id === profile.id),
        testGrok: (setupId) => webhooks.testGrok(profile.profile_id, profile.id, setupId, () => identify()?.id === profile.id),
      },
    );
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    try {
      await server.connect(transport);
      return await transport.handleRequest(c.req.raw);
    } finally {
      await server.close();
    }
  });

  const status = (id: string) =>
    (db.prepare('SELECT created_at AS createdAt FROM mcp_keys WHERE profile_id = ?').get(id) as { createdAt: string } | undefined) ?? { createdAt: null };
  function issue(id: string) {
    const key = 'dym_mcp_' + randomBytes(32).toString('base64url');
    const createdAt = new Date().toISOString();
    webhooks.revokeKey(id, 'legacy');
    db.prepare(`INSERT INTO mcp_keys (profile_id, digest, created_at) VALUES (?, ?, ?)
      ON CONFLICT(profile_id) DO UPDATE SET digest = excluded.digest, created_at = excluded.created_at`).run(id, digest(key), createdAt);
    return { key, createdAt };
  }
  function revoke(profileId: string, keyId = 'legacy'): boolean {
    const change =
      keyId === 'legacy'
        ? db.prepare('DELETE FROM mcp_keys WHERE profile_id = ?').run(profileId)
        : db.prepare('DELETE FROM mcp_connections WHERE id = ? AND profile_id = ?').run(keyId, profileId);
    webhooks.revokeKey(profileId, keyId);
    return !!change.changes;
  }
  function list(profileId: string): McpKeySummary[] {
    return db
      .prepare(`
      SELECT id, name, created_at AS createdAt FROM mcp_connections WHERE profile_id = ?
      UNION ALL SELECT 'legacy', '기존 연결 키', created_at FROM mcp_keys WHERE profile_id = ?
      ORDER BY createdAt DESC
    `)
      .all(profileId, profileId) as unknown as McpKeySummary[];
  }
  function issueNamed(profileId: string, name: string) {
    const id = randomUUID();
    const key = 'dym_mcp_' + randomBytes(32).toString('base64url');
    const createdAt = new Date().toISOString();
    db.prepare('INSERT INTO mcp_connections (id, profile_id, name, digest, created_at) VALUES (?, ?, ?, ?, ?)').run(
      id,
      profileId,
      name,
      digest(key),
      createdAt,
    );
    return { id, key, createdAt, name };
  }
  return { remote, status, issue, revoke, list, issueNamed };
}
