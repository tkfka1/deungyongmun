import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { profileGraph } from './career/graph.js';
import type { Store } from './db.js';
import { JobsRepo } from './jobs/repo.js';

const digest = (key: string) => createHash('sha256').update(key).digest('hex');

export function mcpRoutes(db: DatabaseSync, storeFor: (id: string) => Store) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_keys (
      profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
      digest TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
  `);

  const remote = new Hono();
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
    const match = /^Bearer (dym_mcp_[A-Za-z0-9_-]{43})$/i.exec(c.req.header('Authorization') ?? '');
    const profile = match && (db.prepare('SELECT profile_id FROM mcp_keys WHERE digest = ?').get(digest(match[1]!)) as { profile_id: string } | undefined);
    if (!profile) return c.json({ error: 'MCP 연결 키가 필요합니다.' }, 401, { 'WWW-Authenticate': 'Bearer realm="Deungyongmun"' });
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
    db.prepare(`INSERT INTO mcp_keys (profile_id, digest, created_at) VALUES (?, ?, ?)
      ON CONFLICT(profile_id) DO UPDATE SET digest = excluded.digest, created_at = excluded.created_at`).run(id, digest(key), createdAt);
    return { key, createdAt };
  }
  const revoke = (id: string) => db.prepare('DELETE FROM mcp_keys WHERE profile_id = ?').run(id);
  return { remote, status, issue, revoke };
}
