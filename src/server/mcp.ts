import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { NOTIFICATION_INSTRUCTIONS, registerNotificationTools } from 'hkaimcp/mcp';
import type { Notifier } from 'hkaimcp/notify';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { McpKeySummary } from '../shared/integrations.js';
import { authMiddleware } from './auth.js';
import { profileGraph } from './career/graph.js';
import type { Store } from './db.js';
import { JobsRepo } from './jobs/repo.js';
import type { McpOAuth } from './oauth.js';

const digest = (key: string) => createHash('sha256').update(key).digest('hex');

export function mcpRoutes(db: DatabaseSync, storeFor: (id: string) => Store, notifier: Notifier, bindHost: string, oauth?: McpOAuth) {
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
    CREATE TABLE IF NOT EXISTS mcp_polls (
      subscriber TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      polled_at TEXT NOT NULL
    );
  `);
  // Meta Muse처럼 웹훅이 없는 앱이 정기적으로 list_unread_activity를 부른 때. 설정 화면에 「정기 확인」으로 보인다.
  const notePoll = db.prepare(
    'INSERT INTO mcp_polls (subscriber, profile_id, polled_at) VALUES (?, ?, ?) ON CONFLICT(subscriber) DO UPDATE SET polled_at = excluded.polled_at',
  );
  const pollOf = db.prepare('SELECT polled_at FROM mcp_polls WHERE subscriber = ? AND profile_id = ?');
  const lastPoll = (profileId: string, subscriber: string) => (pollOf.get(subscriber, profileId) as { polled_at: string } | undefined)?.polled_at ?? null;
  const dropPoll = db.prepare('DELETE FROM mcp_polls WHERE subscriber = ? AND profile_id = ?');
  /** 연결이 끝나면 그 연결의 이벤트 구독, 안 읽은 알림 위치·설정(hkaimcp reader), 마지막 확인 기록을 지운다. */
  const forget = async (profileId: string, subscriber: string) => {
    await notifier.removeSubscriber(profileId, subscriber);
    await notifier.removeReader(profileId, subscriber);
    dropPoll.run(subscriber, profileId);
  };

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
    const key = findKey();
    const grant = key ? undefined : token ? await oauthHere?.authenticate(c.req.header('Authorization')) : undefined;
    const profile = key ? { ...key, kind: 'key' } : grant ? { ...grant, kind: 'grant' } : undefined;
    if (!profile) {
      // RFC 6750: a token was sent but not accepted, so the client should refresh it or sign in again.
      const invalid = c.req.header('Authorization') ? ', error="invalid_token"' : '';
      const challenge = oauthHere
        ? `Bearer realm="Deungyongmun", resource_metadata="${oauthHere.resourceMetadataUrl}"${invalid}`
        : `Bearer realm="Deungyongmun"${invalid}`;
      return c.json({ error: 'MCP 인증이 필요합니다.' }, 401, { 'WWW-Authenticate': challenge });
    }
    if (c.req.method !== 'POST') return c.body(null, 405, { Allow: 'POST' });

    const store = storeFor(profile.profile_id);
    const jobs = new JobsRepo(store.db);
    const server = new McpServer(
      { name: 'deungyongmun', version: '0.1.0' },
      {
        instructions: `등용문의 이력서, 공고, 지원 기록, 경력을 읽습니다. 알림 본문의 id로 get_resume, get_job, get_application을 부르세요. ${NOTIFICATION_INSTRUCTIONS}`,
      },
    );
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
    server.registerTool('get_career', { description: '현재 프로필의 경력 기록과 관계를 조회합니다. 코멘트와 수정 전 원문은 제외합니다.', annotations }, () => {
      const { categories, links, items } = profileGraph(store.path);
      return output({
        categories,
        links,
        items: items.map(({ id, categoryId, categoryName, kind, name, detail, period }) => ({ id, categoryId, categoryName, kind, name, detail, period })),
      });
    });

    server.registerTool('list_applications', { description: '현재 프로필의 지원 현황을 조회합니다.', inputSchema: page, annotations }, ({ offset, limit }) =>
      output(jobs.listApplications().slice(offset, offset + limit)),
    );
    server.registerTool('get_application', { description: '현재 프로필의 지원 기록을 조회합니다.', inputSchema: { id }, annotations }, ({ id }) => {
      const record = jobs.getApplication(id);
      return record ? output(record) : missing('지원 기록을 찾을 수 없습니다.');
    });
    // 알림 도구(kongroo-dot·hkwallet과 같은 이름)와 MCP 이벤트 구독(OpenAI dots). 프로필이 소유자, 연결이 구독자다.
    const subscriber = `${profile.kind}:${profile.id}`;
    registerNotificationTools(server, notifier, {
      owner: profile.profile_id,
      subscriber,
      onPoll: () => notePoll.run(subscriber, profile.profile_id, new Date().toISOString()),
    });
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
    void forget(id, 'key:legacy');
    db.prepare(`INSERT INTO mcp_keys (profile_id, digest, created_at) VALUES (?, ?, ?)
      ON CONFLICT(profile_id) DO UPDATE SET digest = excluded.digest, created_at = excluded.created_at`).run(id, digest(key), createdAt);
    return { key, createdAt };
  }
  function revoke(profileId: string, keyId = 'legacy'): boolean {
    const change =
      keyId === 'legacy'
        ? db.prepare('DELETE FROM mcp_keys WHERE profile_id = ?').run(profileId)
        : db.prepare('DELETE FROM mcp_connections WHERE id = ? AND profile_id = ?').run(keyId, profileId);
    void forget(profileId, `key:${keyId}`);
    return !!change.changes;
  }
  function list(profileId: string): McpKeySummary[] {
    const rows = db
      .prepare(`
      SELECT id, name, created_at AS createdAt FROM mcp_connections WHERE profile_id = ?
      UNION ALL SELECT 'legacy', '기존 연결 키', created_at FROM mcp_keys WHERE profile_id = ?
      ORDER BY createdAt DESC
    `)
      .all(profileId, profileId) as unknown as McpKeySummary[];
    return rows.map((row) => ({ ...row, lastPoll: lastPoll(profileId, `key:${row.id}`) }));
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
  return { remote, status, issue, revoke, list, issueNamed, lastPoll, forget };
}
