// MCP 연동 전체를 실제 HTTP 서버와 공식 MCP SDK 클라이언트로 확인한다:
// OAuth(프로필 승인), 연결 키, 알림 도구(Grok·Paseo·dots), 설정 화면의 웹훅 관리 API, 예전 웹훅 표 옮기기.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, test, type TestContext } from 'node:test';
import { serve } from '@hono/node-server';
import { auth, discoverOAuthProtectedResourceMetadata, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { generateWebhookSecret, nodeTransport, pollRequest, verifyGrokWebhook, verifyStandardWebhook } from 'hkaimcp';
import type { CareerGraph } from '../shared/career.js';
import type { CareerIntake } from '../shared/careerIntake.js';
import type { JobInsight, JobReview, RequirementReview } from '../shared/job.js';
import type { MockInterview } from '../shared/mockInterview.js';
import { MUSE_REQUEST } from '../shared/integrations.js';
import { z } from 'zod';
import { portfolioRevision } from './agentTools.js';
import { createApp } from './app.js';
import { makeAccount } from './config.js';
import { Store } from './db.js';
import { type HubDeps, ProfileHub, type ProfileView } from './profiles.js';

const dirs: string[] = [];
// Windows는 열려 있는 SQLite 파일을 지우지 못한다. 임시 폴더라 남아도 괜찮으니 거기서만 넘어간다 (profiles.test.ts와 같다).
after(() =>
  dirs.forEach((d) => {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch (err) {
      if (process.platform !== 'win32') throw err;
    }
  }),
);

interface Hit {
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

async function receiver() {
  const hits: Hit[] = [];
  let answer: (hit: Hit) => { status: number; body?: string } = () => ({ status: 200 });
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const hit = { path: req.url ?? '/', headers: req.headers, body: Buffer.concat(chunks).toString() };
    hits.push(hit);
    const reply = answer(hit);
    res.writeHead(reply.status, { 'Content-Type': 'application/json' }).end(reply.body ?? '{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    hits,
    at: (path: string) => hits.filter((hit) => hit.path === path),
    url: (path: string) => `http://hooks.lan:${port}${path}`,
    reply: (fn: typeof answer) => void (answer = fn),
    // hooks.lan을 사설 주소로 '찾은' 것처럼 하고, 소켓은 이 서버로 붙인다.
    post: {
      lookup: async () => [{ address: '192.168.70.7', family: 4 as const }],
      transport: (request: Parameters<typeof nodeTransport>[0], signal: AbortSignal) =>
        nodeTransport({ ...request, destination: { address: '127.0.0.1', family: 4 } }, signal),
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const PASSWORD = 'correct-horse-battery';

/** 실제 서버를 띄운다. withOAuth면 계정과 MCP 주소를 켜서 원격 OAuth가 열린다. */
async function start(
  hooks: Awaited<ReturnType<typeof receiver>>,
  options: { withOAuth?: boolean; before?: (dataDir: string) => void; clientDocuments?: HubDeps['clientDocuments'] } = {},
) {
  const dataDir = mkdtempSync(join(tmpdir(), 'dym-mcp-'));
  dirs.push(dataDir);
  options.before?.(dataDir);
  let hub: ProfileHub | undefined;
  let app: ReturnType<ProfileHub['root']> | undefined;
  const server = serve({ fetch: (req, env) => (app as NonNullable<typeof app>).fetch(req, env), port: 0, hostname: '127.0.0.1' });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://localhost:${port}`;
  const store = Store.open(dataDir);
  store.seedIfEmpty();
  const config = {
    host: '127.0.0.1',
    account: options.withOAuth ? makeAccount('owner', PASSWORD) : null,
    dataDir,
    ...(options.withOAuth && { mcpOrigin: base }),
  };
  const pdf = { render: async () => Buffer.from('') };
  hub = new ProfileHub({
    config,
    store,
    pdf,
    webhookPost: hooks.post,
    createApp: (s, publish) => createApp({ config, store: s, pdf, publish }),
    ...(options.clientDocuments && { clientDocuments: options.clientDocuments }),
  });
  app = hub.root();

  const jar = new Map<string, string>();
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const call = async (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: { 'content-type': 'application/json', Origin: base, ...(jar.size ? { cookie: cookie() } : {}), ...extra },
      ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    for (const set of res.headers.getSetCookie()) {
      const [pair] = set.split(';');
      const [name, value] = (pair ?? '').split('=');
      if (name) value ? jar.set(name, value) : jar.delete(name);
    }
    return res;
  };
  if (options.withOAuth) {
    const login = await call('POST', '/login', new URLSearchParams({ username: 'owner', password: PASSWORD }).toString(), {
      'content-type': 'application/x-www-form-urlencoded',
    });
    assert.ok(login.status === 302 || login.status === 303, `login ${login.status}`);
  }
  await call('POST', '/api/profiles/default/select', {});
  return {
    base,
    call,
    jar,
    hub,
    // 이벤트는 응답 뒤에 비동기로 쌓이고 보내진다. 보낼 것이 연달아 없을 때까지 기다린다.
    deliver: async () => {
      const notifier = (hub as unknown as { notifier: { deliverDue(): Promise<number> } }).notifier;
      for (let idle = 0, i = 0; idle < 3 && i < 200; i++) {
        await new Promise((resolve) => setTimeout(resolve, 15));
        idle = (await notifier.deliverDue()) === 0 ? idle + 1 : 0;
      }
    },
    close: () =>
      new Promise<void>((resolve) => {
        hub?.close();
        server.close(() => resolve());
      }),
  };
}

async function connect(app: Awaited<ReturnType<typeof start>>, name: string, key: string, serverUrl = `${app.base}/mcp`) {
  const client = new Client({ name, version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(serverUrl), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}

async function keyClient(app: Awaited<ReturnType<typeof start>>, name = 'agent', write?: boolean) {
  const issued = await app.call('POST', '/api/mcp/keys', { name, write });
  assert.equal(issued.status, 201);
  const result = (await issued.json()) as { key: string; id: string; write: boolean };
  assert.equal(result.write, write === true);
  return { client: await connect(app, name, result.key), ...result };
}

async function oauthGrants(app: Awaited<ReturnType<typeof start>>) {
  const response = await app.call('GET', '/api/mcp/oauth');
  assert.equal(response.status, 200);
  const { grants } = (await response.json()) as { grants: { id: string; name: string; write: boolean; muse?: true; lastPoll: string | null }[] };
  return grants;
}

type TestApp = Awaited<ReturnType<typeof start>>;

// 연결 절차가 생기기 전부터 존재하던 두 번째 프로필을 준비한다.
async function selectExisting(app: TestApp, name: string) {
  const id = randomBytes(4).toString('hex');
  app.hub
    .storeFor('default')
    .db.prepare('INSERT INTO profiles (id, name, color, created_at) VALUES (?, ?, ?, ?)')
    .run(id, name, 'jade', new Date().toISOString());
  assert.equal((await app.call('POST', `/api/profiles/${id}/select`, {})).status, 200);
  return { id };
}

const museDocument = 'https://connectors.muse.ai/oauth/dym-client.json';
const callback = 'http://127.0.0.1:47322/callback';
const metadata = { client_name: 'Muse', redirect_uris: [callback], token_endpoint_auth_method: 'none' };
const museOptions = {
  withOAuth: true,
  clientDocuments: {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    transport: async ({ url }) =>
      url.href === museDocument
        ? { status: 200, body: JSON.stringify({ client_id: museDocument, ...metadata }), headers: {} as Record<string, string> }
        : { status: 404, body: '', headers: {} as Record<string, string> },
  },
} satisfies NonNullable<Parameters<typeof start>[1]>;

async function startMuse(t: TestContext) {
  const hooks = await receiver();
  const app = await start(hooks, museOptions);
  t.after(async () => {
    await app.close();
    await hooks.close();
  });
  return app;
}

// 두 클라이언트의 표시 이름은 같다. 하나만 Muse가 제공한 앱 정보 문서를 쓴다.
function sdkProvider(muse: boolean) {
  const state: { client?: OAuthClientInformationMixed; tokens?: OAuthTokens; authUrl?: URL; verifier?: string } = {};
  const provider: OAuthClientProvider = {
    redirectUrl: callback,
    ...(muse && { clientMetadataUrl: museDocument }),
    clientMetadata: { ...metadata, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] },
    clientInformation: () => state.client,
    saveClientInformation: (c) => void (state.client = c),
    tokens: () => state.tokens,
    saveTokens: (t) => void (state.tokens = t),
    redirectToAuthorization: (url) => void (state.authUrl = url),
    saveCodeVerifier: (v) => void (state.verifier = v),
    codeVerifier: () => state.verifier!,
  };
  return { state, provider };
}

interface Enrollment {
  id: string;
  name: string;
  color: string;
  issuer: string;
  mcpUrl: string;
  copy: boolean;
}

const enrollmentPath = '/api/profiles/enrollment';

function checkProfileUrl(app: TestApp, url: string) {
  const { pathname } = new URL(url);
  assert.match(pathname, /^\/mcp\/p\/[0-9a-f]{32}$/);
  assert.equal(url, app.base + pathname);
}

async function profileUrl(app: TestApp) {
  const response = await app.call('GET', '/api/mcp/oauth');
  assert.equal(response.status, 200);
  const { mcpUrl } = (await response.json()) as { mcpUrl: string };
  checkProfileUrl(app, mcpUrl);
  return mcpUrl;
}

async function profiles(app: TestApp) {
  const res = await app.call('GET', '/api/profiles');
  assert.equal(res.status, 200);
  return (await res.json()) as { current: string | null; profiles: ProfileView[]; enrollment?: Enrollment; museSetup?: string };
}

async function beginEnrollment(app: TestApp, input: { name: string; sourceId?: string; color?: string; pin?: string }) {
  assert.equal((await app.call('POST', '/api/profiles/leave', {})).status, 204);
  const before = await profiles(app);
  const started = await app.call('POST', enrollmentPath, input);
  assert.equal(started.status, 202);
  const pending = (await started.json()) as Enrollment;
  assert.ok(pending.id && pending.color);
  checkProfileUrl(app, pending.mcpUrl);
  assert.deepEqual(pending, {
    id: pending.id,
    name: input.name,
    color: input.color ?? pending.color,
    issuer: app.base,
    mcpUrl: pending.mcpUrl,
    copy: !!input.sourceId,
  });
  const after = await profiles(app);
  assert.equal(after.current, null);
  assert.deepEqual(after.enrollment, pending);
  assert.deepEqual(after.profiles, before.profiles);
  return pending;
}

async function finishEnrollment(app: TestApp, pending: Enrollment, connected: boolean) {
  const response = await app.call('POST', `${enrollmentPath}/${pending.id}/finish`, {});
  assert.equal(response.status, connected ? 200 : 202);
  assert.deepEqual(await response.json(), { connected });
  const view = await profiles(app);
  assert.equal(view.current, connected ? pending.id : null);
  if (connected) {
    assert.equal(await profileUrl(app), pending.mcpUrl);
    assert.ok(!view.enrollment);
    assert.equal(view.museSetup, pending.copy ? undefined : 'pending');
  } else {
    assert.deepEqual(view.enrollment, pending);
    assert.ok(!view.profiles.some(({ id }) => id === pending.id));
  }
}

async function consentPage(app: TestApp, muse: boolean, serverUrl = `${app.base}/mcp`) {
  const { state, provider } = sdkProvider(muse);
  assert.equal(await auth(provider, { serverUrl }), 'REDIRECT');
  assert.equal(state.authUrl?.searchParams.get('resource'), serverUrl);
  const authorize = await fetch(state.authUrl!, { redirect: 'manual' });
  assert.equal(authorize.status, 303);
  const next = new URL(authorize.headers.get('location')!);
  const page = await app.call('GET', next.pathname + next.search);
  return { state, provider, page, html: await page.text(), serverUrl };
}

function submitApproval(app: TestApp, html: string, write: boolean, pin?: string) {
  const form = new URLSearchParams({
    request: /name="request" value="([^"]+)"/.exec(html)?.[1] ?? '',
    nonce: /name="nonce" value="([^"]+)"/.exec(html)?.[1] ?? '',
    decision: 'allow',
    ...(write && { write: '1' }),
    ...(pin && { pin }),
  });
  return app.call('POST', '/oauth/consent', form.toString(), { 'content-type': 'application/x-www-form-urlencoded' });
}

async function approveEnrollment(app: TestApp, pending: Enrollment, write: boolean, url?: string) {
  const { provider, page, html, serverUrl } = await consentPage(app, true, url);
  assert.equal(page.status, 200);
  assert.ok(html.includes(pending.name) && html.includes(`프로필 ID ${pending.id}`));
  const approved = await submitApproval(app, html, write);
  assert.equal(approved.status, 303);
  const authorizationCode = new URL(approved.headers.get('location')!).searchParams.get('code');
  assert.ok(authorizationCode);
  await finishEnrollment(app, pending, false);
  return async () => {
    assert.equal(await auth(provider, { serverUrl, authorizationCode }), 'AUTHORIZED');
    const tokens = await provider.tokens();
    assert.ok(tokens?.access_token);
    return tokens.access_token;
  };
}

const text = (result: unknown) => (result as { content: { text: string }[] }).content[0]?.text ?? '';
const json = (result: unknown) => JSON.parse(text(result));

describe('MCP connections and notifications', () => {
  test('previous named keys and single keys keep read access but never gain write access', async (t) => {
    const hooks = await receiver();
    const key = `dym_mcp_${randomBytes(32).toString('base64url')}`;
    const app = await start(hooks, {
      before(dataDir) {
        const db = new DatabaseSync(join(dataDir, 'deungyongmun.db'));
        db.exec('CREATE TABLE mcp_connections (id TEXT PRIMARY KEY, profile_id TEXT, name TEXT, digest TEXT, created_at TEXT)');
        db.prepare("INSERT INTO mcp_connections VALUES ('old', 'default', '기존', ?, '2025-01-01')").run(createHash('sha256').update(key).digest('hex'));
        db.close();
      },
    });
    t.after(async () => {
      await app.close();
      await hooks.close();
    });
    const legacy = (await (await app.call('POST', '/api/mcp/key', {})).json()) as { key: string };
    for (const token of [key, legacy.key]) {
      const client = await connect(app, 'old', token);
      assert.deepEqual(json(await client.callTool({ name: 'get_workspace' })), { profileId: 'default', profile: '나', write: false });
      assert.ok(!(await client.listTools()).tools.some((tool) => tool.name === 'save_resume'));
      await client.close();
    }
    const keys = (await (await app.call('GET', '/api/mcp/keys')).json()) as { write: boolean }[];
    assert.deepEqual(
      keys.map((item) => item.write),
      [false, false],
    );
  });

  test('write keys, reads, events and keys in another browser tab stay with their own profile', async (t) => {
    const hooks = await receiver();
    const app = await start(hooks);
    const reader = await keyClient(app, 'Muse 조회');
    const writer = await keyClient(app, 'Muse 편집', true);
    t.after(async () => {
      await reader.client.close();
      await writer.client.close();
      await app.close();
      await hooks.close();
    });
    assert.equal((await app.call('POST', '/api/mcp/keys', { name: '잘못된 권한', write: 'true' })).status, 400);
    const allowed = (await reader.client.listTools()).tools.map(({ name }) => name);
    const editable = (await writer.client.listTools()).tools.map(({ name }) => name);
    for (const read of [
      'get_workspace',
      'get_career_interview',
      'get_mock_interview',
      'list_mock_interviews',
      'get_resume_format',
      'search_jobs',
      'search_wanted_jobs',
      'search_company_jobs',
      'screen_job',
      'list_job_review_requests',
      'analyze_job',
    ])
      assert.ok(allowed.includes(read), read);
    for (const change of [
      'register_job',
      'save_job_cover',
      'save_job_analysis',
      'save_job_review',
      'save_resume',
      'save_career_interview',
      'save_mock_interview',
      'save_portfolio_item',
      'add_career_memo',
      'list_resume_notes',
      'save_resume_note',
      'set_notification_webhook',
    ]) {
      assert.ok(!allowed.includes(change) && editable.includes(change), change);
    }
    const posting = { company: '예시 회사', title: '서비스 개발자', description: '웹 서비스 운영과 배포' };
    assert.equal((await reader.client.callTool({ name: 'register_job', arguments: posting })).isError, true);
    await assert.rejects(reader.client.request({ method: 'events/subscribe', params: {} }, z.looseObject({})), { code: -32601 });
    assert.deepEqual(json(await reader.client.callTool({ name: 'list_jobs' })), []);
    const other = await selectExisting(app, '다른 프로필');
    const stale = { 'X-Dym-Profile': 'default' };
    assert.equal((await app.call('POST', '/api/mcp/keys', { name: '다른 탭', write: true }, stale)).status, 409);
    assert.equal((await app.call('GET', '/api/mcp/oauth', undefined, stale)).status, 409);
    assert.equal((await app.call('POST', '/api/jobs', posting, stale)).status, 409);
    assert.equal((await app.call('PUT', '/api/jobs/example/cover', {}, stale)).status, 409);
    assert.equal((await app.call('DELETE', '/api/jobs/example/cover', undefined, stale)).status, 409);
    assert.deepEqual(await (await app.call('GET', '/api/mcp/keys')).json(), []);
    const second = await keyClient(app, 'Muse 편집', true);
    assert.deepEqual(json(await second.client.callTool({ name: 'get_workspace' })), { profileId: other.id, profile: '다른 프로필', write: true });
    assert.deepEqual(json(await writer.client.callTool({ name: 'get_workspace' })), { profileId: 'default', profile: '나', write: true });
    const inserted = await writer.client.callTool({ name: 'register_job', arguments: posting });
    assert.ok(!inserted.isError, text(inserted));
    await app.deliver();
    const [job] = json(await reader.client.callTool({ name: 'list_jobs' }));
    assert.equal(job.title, posting.title);
    const detail = json(await reader.client.callTool({ name: 'get_job', arguments: { id: job.id } }));
    assert.deepEqual([detail.documents, detail.tailoredResumeId], [[], null]);
    assert.deepEqual(json(await second.client.callTool({ name: 'list_jobs' })), []);
    assert.equal((await second.client.callTool({ name: 'get_job', arguments: { id: job.id } })).isError, true);
    const unread = json(await reader.client.callTool({ name: 'list_unread_activity' }));
    assert.ok(unread.events.some((event: { id: string }) => event.id === job.id));
    assert.deepEqual(json(await second.client.callTool({ name: 'list_unread_activity' })).events, []);
    await second.client.close();
    assert.equal((await app.call('DELETE', `/api/profiles/${other.id}`, {})).status, 204);
    assert.equal((await app.call('POST', '/mcp', {}, { Authorization: `Bearer ${second.key}` })).status, 401);
  });

  test('새 프로필에서 웹과 MCP가 같은 인터뷰를 이어 가고 다른 프로필은 읽거나 수정할 수 없다', async (t) => {
    const hooks = await receiver();
    const app = await start(hooks);
    const original = await keyClient(app, '기존 프로필', true);
    await selectExisting(app, '새 프로필');
    const reader = await keyClient(app, '경력 조회');
    const writer = await keyClient(app, '경력 편집', true);
    t.after(async () => {
      await Promise.all([reader.client.close(), writer.client.close(), original.client.close()]);
      await app.close();
      await hooks.close();
    });
    const path = '/api/career/intake';
    const view = async () => (await (await app.call('GET', path)).json()) as CareerIntake;
    const read = async (connection: Client) => {
      const reply = await connection.callTool({ name: 'get_career_interview' });
      assert.ok(!reply.isError, text(reply));
      return json(reply);
    };
    const save = (connection: Client, input: Record<string, unknown>) => connection.callTool({ name: 'save_career_interview', arguments: input });
    assert.match(writer.client.getInstructions() ?? '', /get_career_interview/);
    const first = await read(reader.client);
    assert.equal(first.write, false);
    assert.equal(first.next.topic, 'role');
    assert.equal(first.revision, (await view()).revision);
    const input = { expectedRevision: first.revision, role: '백엔드 개발', confirmed: true };
    assert.equal((await save(reader.client, input)).isError, true);
    assert.equal((await save(writer.client, { ...input, confirmed: false })).isError, true);
    assert.equal((await save(writer.client, { ...input, profileId: 'default' })).isError, true);
    assert.equal((await save(original.client, input)).isError, true);
    assert.equal((await view()).revision, first.revision);
    const saved = await save(writer.client, input);
    assert.ok(!saved.isError, text(saved));
    const goals = await view();
    assert.deepEqual(json(saved), goals);
    assert.equal(goals.next?.topic, 'location');
    const updated = await app.call('PUT', path, {
      expectedRevision: goals.revision,
      location: '서울',
      level: 'entry',
      skipped: ['education', 'certifications'],
    });
    assert.equal(updated.status, 200);
    const stale = await save(writer.client, { ...input, expectedRevision: goals.revision, location: '부산' });
    assert.equal(stale.isError, true);
    assert.equal(json(stale).status, 409);
    const resumed = await read(reader.client);
    assert.equal(resumed.location, '서울');
    assert.equal(resumed.next.topic, 'projects');
    const project = { categoryId: 'projects', name: '플랫폼 테스트', detail: '브라우저 테스트를 자동화했습니다.', appendComment: '개인 메모' };
    const result = await writer.client.callTool({ name: 'save_portfolio_item', arguments: project });
    assert.ok(!result.isError, text(result));
    const followUp = await read(writer.client);
    assert.equal(followUp.next.topic, 'skills');
    assert.doesNotMatch(JSON.stringify(followUp), /개인 메모|브라우저 테스트/);
    assert.equal((await view()).revision, followUp.revision);
    const done = await save(writer.client, { confirmed: true, expectedRevision: followUp.revision, skipped: [...followUp.skipped, 'skills'] });
    assert.ok(!done.isError, text(done));
    assert.equal(json(done).next, null);
    assert.deepEqual(await view(), json(done));
    await app.call('POST', '/api/profiles/default/select', {});
    assert.equal((await view()).role, '');
    assert.equal((await read(original.client)).next.topic, 'role');
    assert.equal((await read(reader.client)).next, null);
  });

  test('Muse가 실제 문답을 승인 후 한 번만 저장하고, 총점은 각 답변의 점수로 계산한다', async (t) => {
    const app = await startMuse(t);
    const enrollment = await beginEnrollment(app, { name: '면접 연습' });
    const issue = await approveEnrollment(app, enrollment, true);
    const writer = await connect(app, 'muse', await issue());
    t.after(() => writer.close());
    const list = (status: string) => writer.callTool({ name: 'list_mock_interviews', arguments: { status } });
    assert.deepEqual(json(await list('pending')), [], 'MCP를 먼저 열어도 면접 테이블이 준비된다');
    await finishEnrollment(app, enrollment, true);
    const { client: reader } = await keyClient(app, '면접 읽기');
    t.after(() => reader.close());

    const path = '/api/mock-interviews';
    const request = { kind: '경험', focus: '장애 대응', questionCount: 2 };
    const response = await app.call('POST', path, request);
    assert.equal(response.status, 201);
    const record = (await response.json()) as MockInterview;
    const { id } = record;
    const view = async () => (await (await app.call('GET', `${path}/${id}`)).json()) as MockInterview;
    assert.equal(record.score, null);
    assert.equal(record.status, 'pending');
    assert.equal(record.company, '');
    assert.equal(record.title, '');
    assert.equal(json(await list('pending'))[0].id, id);
    assert.deepEqual(json(await list('completed')), []);
    const guide = json(await reader.callTool({ name: 'get_mock_interview', arguments: { id } }));
    assert.equal(guide.focus, request.focus);
    assert.equal(guide.write, false);
    assert.equal(guide.criteria.length, 4);
    assert.match(guide.instructions.join(' '), /읽기 전용/);
    const answer = {
      question: '장애를 어떻게 발견했나요?',
      answer: '배포 직후 오류율이 오르는 것을 보고 담당자에게 알렸습니다.',
      feedback: '장애를 발견한 시점과 직접 한 일을 설명했습니다.',
      suggestion: '어떤 지표를 확인했는지도 설명해 보세요.',
      scores: { relevance: 25, evidence: 19, reasoning: 11, clarity: 20 },
    };
    const result = {
      summary: '발견 과정은 구체적이지만 복구 방법을 선택한 근거를 보완하세요.',
      strengths: ['사례를 직접 겪은 순서대로 설명했습니다.'],
      improvements: ['복구 판단 기준을 덧붙이세요.'],
      answers: [
        answer,
        {
          question: '그 다음에는 무엇을 했나요?',
          answer: '직전 버전으로 되돌렸습니다.',
          feedback: '복구 방법을 밝혔습니다.',
          suggestion: '되돌린 이유와 결과도 알려주세요.',
          scores: { relevance: 21, evidence: 12, reasoning: 0, clarity: 21 },
        },
      ],
    };
    const save = (change: Record<string, unknown> = {}, client = writer) =>
      client.callTool({
        name: 'save_mock_interview',
        arguments: { id, confirmed: true, ...result, ...change },
      });
    assert.equal((await save({}, reader)).isError, true);
    for (const invalid of [
      { confirmed: false },
      { confirmed: undefined },
      { score: 100 },
      { strengths: [] },
      { improvements: [' '] },
      { answers: [answer] },
      ...[26, -1, 3.5, '20'].map((evidence) => ({ answers: [{ ...answer, scores: { ...answer.scores, evidence } }, answer] })),
      { answers: [{ ...answer, answer: ' ' }, answer] },
    ])
      assert.equal((await save(invalid)).isError, true);
    assert.deepEqual(await view(), record);
    const saved = json(await save());
    assert.equal(saved.score, 65);
    assert.equal((await app.call('DELETE', `${path}/${id}?status=pending`, {})).status, 409);
    assert.equal(saved.status, 'completed');
    assert.ok(saved.completedAt);
    assert.deepEqual(json(await save()), saved);
    assert.equal((await save({ summary: '다른 평가' })).isError, true);
    assert.deepEqual(await view(), { ...record, ...result, ...saved });
    assert.deepEqual(json(await list('pending')), []);
    const summaries = json(await list('completed'));
    assert.equal(summaries[0].score, saved.score);
    assert.ok(!('answers' in summaries[0]));
    assert.deepEqual(await (await app.call('GET', path)).json(), summaries);
    assert.deepEqual(json(await reader.callTool({ name: 'get_mock_interview', arguments: { id } })).answers, result.answers);

    const next = (await (await app.call('POST', path, request)).json()) as MockInterview;
    const copy = await beginEnrollment(app, { name: '면접 사본', sourceId: enrollment.id });
    const issueCopy = await approveEnrollment(app, copy, false);
    const clone = await connect(app, 'muse copy', await issueCopy());
    t.after(() => clone.close());
    await finishEnrollment(app, copy, true);
    assert.deepEqual(json(await clone.callTool({ name: 'list_mock_interviews' })), summaries);
    assert.equal((await clone.callTool({ name: 'get_mock_interview', arguments: { id: next.id } })).isError, true);
    assert.equal((await app.call('DELETE', `${path}/${id}`, {})).status, 204);
    assert.deepEqual(json(await list('completed')), summaries);
  });

  test('모의면접은 현재 프로필의 공고와 지원만 참조하고, 원본을 삭제해도 당시 회사와 직무를 보존한다', async (t) => {
    const app = await startMuse(t);
    const path = '/api/mock-interviews';
    const { client } = await keyClient(app, '면접', true);
    t.after(() => client.close());
    const request = { kind: '직무', questionCount: 1, focus: '' };
    const create = (extra: Record<string, unknown>) => app.call('POST', path, { ...request, ...extra });
    for (const invalid of [
      { kind: '없음' },
      { questionCount: 0 },
      { questionCount: 11 },
      { questionCount: 1.5 },
      { focus: 'x'.repeat(501) },
      { status: 'completed' },
      { company: '임의' },
    ]) {
      assert.equal((await create(invalid)).status, 400);
    }
    assert.equal((await create({ jobId: 'missing' })).status, 404);
    const register = async (title: string) =>
      json(await client.callTool({ name: 'register_job', arguments: { company: '가상 상점', title, description: '웹 서비스 운영' } })).id;
    const jobId = await register('웹 개발자');
    const otherId = await register('서버 개발자');
    const application = (await (await app.call('POST', '/api/jobs/applications', { jobId })).json()) as { id: string };
    const applicationId = application.id;
    assert.equal((await create({ jobId: otherId, applicationId })).status, 404);
    const record = (await (await create({ applicationId })).json()) as MockInterview;
    const jobRecord = (await (await create({ jobId: otherId })).json()) as MockInterview;
    const { id } = record;
    assert.equal(record.jobId, jobId);
    assert.equal(record.applicationId, applicationId);
    assert.equal(record.company, '가상 상점');
    assert.equal(record.title, '웹 개발자');
    assert.equal(jobRecord.title, '서버 개발자');
    assert.deepEqual(
      json(await client.callTool({ name: 'list_mock_interviews', arguments: { offset: 1, limit: 1 } })).map((entry: MockInterview) => entry.id),
      [id],
    );
    await selectExisting(app, '별도 프로필');
    assert.equal((await app.call('POST', path, request, { 'X-Dym-Profile': 'default' })).status, 409);
    assert.equal((await app.call('GET', `${path}/${id}`)).status, 404);
    assert.equal((await app.call('DELETE', `${path}/${id}`, {})).status, 404);
    assert.equal((await create({ jobId })).status, 404);
    assert.equal((await create({ applicationId })).status, 404);
    const { client: other } = await keyClient(app, '다른 면접', true);
    t.after(() => other.close());
    assert.deepEqual(json(await other.callTool({ name: 'list_mock_interviews' })), []);
    assert.equal((await other.callTool({ name: 'get_mock_interview', arguments: { id } })).isError, true);
    const save = (connection: Client) =>
      connection.callTool({
        name: 'save_mock_interview',
        arguments: {
          id,
          confirmed: true,
          summary: '경험을 보완하세요.',
          strengths: ['간결한 답변'],
          improvements: ['사례 추가'],
          answers: [
            {
              question: '지원 동기는 무엇인가요?',
              answer: '개발이 좋아서입니다.',
              feedback: '사례가 없습니다.',
              suggestion: '프로젝트 경험을 들려주세요.',
              scores: { relevance: 12, evidence: 0, reasoning: 0, clarity: 8 },
            },
          ],
        },
      });
    assert.equal((await save(other)).isError, true);
    await app.call('POST', '/api/profiles/default/select', {});
    assert.equal((await save(client)).isError, undefined);
    assert.equal((await app.call('DELETE', `/api/jobs/applications/${applicationId}`, {})).status, 204);
    assert.equal((await app.call('DELETE', `/api/jobs/${jobId}`, {})).status, 204);
    const current = (await (await app.call('GET', `${path}/${id}`)).json()) as MockInterview;
    assert.equal(current.title, record.title);
    assert.equal(current.company, record.company);
    assert.equal(current.score, 20);
    assert.equal((await app.call('DELETE', `${path}/${id}?status=completed`, {})).status, 204);
    assert.equal((await save(client)).isError, true);
    assert.equal((await app.call('GET', `${path}/${id}`)).status, 404);
  });

  test('검토 대기는 프로필에만 남고 권한과 현재 공고에 맞는 의견만 저장한다', async (t) => {
    const hooks = await receiver();
    const app = await start(hooks, museOptions);
    const { client } = await keyClient(app, '검토 편집', true);
    const { client: reader } = await keyClient(app, '검토 조회');
    t.after(async () => {
      await reader.close();
      await client.close();
      await app.close();
      await hooks.close();
    });
    const run = async (name: string, args: Record<string, unknown> = {}, write = false) => {
      const reply = await (write ? client : reader).callTool({ name, arguments: args });
      assert.ok(!reply.isError, text(reply).slice(0, 180));
      return json(reply);
    };
    const { id: jobId } = await run('register_job', { company: '예시', title: '테스트 엔지니어', description: '필수 요건\nKubernetes 배포 경험' }, true);
    const path = `/api/jobs/${jobId}/review`;
    const view = async () => (await (await app.call('GET', path)).json()) as JobReview;
    assert.deepEqual(await view(), { pending: null, answer: null, revision: null });
    const ask = { question: '필수 경력이 부족하지 않을까?', revision: null };
    assert.equal((await app.call('PUT', path, { ...ask, question: ' ' })).status, 400);
    assert.equal((await app.call('PUT', path, ask, { 'X-Dym-Profile': 'wrong' })).status, 409);
    assert.equal((await app.call('PUT', path, ask)).status, 200);
    const initial = await view();
    assert.equal(initial.pending?.question, ask.question);
    assert.equal((await app.call('PUT', path, ask)).status, 409);
    const queue = await run('list_job_review_requests');
    assert.deepEqual(
      queue.map((r: { jobId: string }) => r.jobId),
      [jobId],
    );
    assert.deepEqual(await run('list_job_review_requests'), queue);
    const data = await run('analyze_job', { jobId });
    assert.equal(data.reviewRequest.question, ask.question);
    const answer = {
      jobId,
      reviewRevision: data.reviewRevision,
      decision: 'check',
      reason: '배포 경험이 있습니다.',
      concern: '근무 기간을 확인해야 합니다.',
      nextStep: '담당한 서비스 범위를 적으세요.',
    };
    const save = (args = answer, connection = client) => connection.callTool({ name: 'save_job_review', arguments: args });
    assert.equal((await save(answer, reader)).isError, true);
    assert.equal((await save({ ...answer, reason: '' })).isError, true);
    assert.equal((await app.call('PUT', path, { question: null, revision: initial.revision })).status, 200);
    assert.equal((await save()).isError, true);
    const canceled = await view();
    assert.equal(canceled.pending, null);
    await app.call('PUT', path, { ...ask, revision: canceled.revision });
    const update = await run('analyze_job', { jobId });
    const accepted = { ...answer, reviewRevision: update.reviewRevision };
    assert.ok(!(await save(accepted)).isError);
    assert.equal((await save(accepted)).isError, true);
    const done = await view();
    assert.equal(done.pending, null);
    assert.equal(done.answer?.outdated, false);
    assert.equal(done.answer?.concern, answer.concern);
    assert.deepEqual(await run('list_job_review_requests'), []);
    assert.deepEqual(await run('list_applications'), []);
    assert.equal((await run('analyze_job', { jobId })).source, 'local');
    const prior = await run('analyze_job', { jobId });
    await run('save_portfolio_item', { categoryId: 'projects', name: '배포 작업 개선', detail: 'Kubernetes 배포 경험' }, true);
    assert.equal((await view()).answer?.outdated, true);
    assert.equal((await save({ ...answer, reviewRevision: prior.reviewRevision })).isError, true);
    await app.call('PUT', path, { ...ask, revision: done.revision });
    const copy = await beginEnrollment(app, { name: '복사본', sourceId: 'default' });
    const exchange = await approveEnrollment(app, copy, false);
    await exchange();
    await finishEnrollment(app, copy, true);
    assert.equal((await view()).pending, null);
    assert.equal((await view()).answer?.reason, answer.reason);
    assert.equal((await run('list_job_review_requests')).length, 1);
    await app.call('POST', '/api/profiles/default/select', {});
    await app.call('DELETE', `/api/jobs/${jobId}`);
    for (const extra of [{ description: '배포 자동화 경험\n마감일 2020-01-01' }, { url: 'https://www.wanted.co.kr/wd/123' }]) {
      const otherJob = await run('register_job', { company: '테스트', title: '엔지니어', ...extra }, true);
      const fresh = await run('analyze_job', { jobId: otherJob.id });
      assert.equal((await save({ ...answer, jobId: otherJob.id, reviewRevision: fresh.reviewRevision, decision: 'recommend' })).isError, true);
    }
    assert.equal((await app.call('GET', path)).status, 404);
    assert.deepEqual(await run('list_job_review_requests'), []);
  });

  test('an agent can classify a posting and attach a long formatted resume through MCP without a model provider', async (t) => {
    const hooks = await receiver();
    const app = await start(hooks);
    const { client } = await keyClient(app, '이력서 작성', true);
    t.after(async () => {
      await client.close();
      await app.close();
      await hooks.close();
    });
    const run = async (name: string, args: Record<string, unknown> = {}) => {
      const reply = await client.callTool({ name, arguments: args });
      assert.ok(!reply.isError, text(reply).slice(0, 200));
      return json(reply);
    };
    const { id: jobId } = await run('register_job', { company: '테스트', title: '서비스 개발자', description: 'Kubernetes를 이용한 서비스 운영 경험' });
    await run('save_portfolio_item', { categoryId: 'projects', name: '컨테이너 전환', detail: 'Kubernetes에서 서비스를 운영했습니다.' });
    const before = await run('analyze_job', { jobId });
    assert.equal(before.source, 'local');
    const classification = { jobId, revision: before.revision, requirements: [{ index: 0, kind: 'required' }] };
    const insights = async () => ((await (await app.call('GET', '/api/jobs/insights')).json()) as JobInsight[])[0]!;
    const review = async () => (await (await app.call('GET', `/api/jobs/${jobId}/requirements`)).json()) as RequirementReview;
    for (const requirements of [[...classification.requirements, ...classification.requirements], [{ index: 500, kind: 'preferred' }]]) {
      const rejected = await client.callTool({ name: 'save_job_analysis', arguments: { ...classification, requirements } });
      assert.equal(rejected.isError, true, 'duplicate or invalid line');
    }
    assert.equal((await insights()).source, 'local');
    const analysis = await run('save_job_analysis', classification);
    assert.equal(analysis.source, 'agent');
    assert.equal((await client.callTool({ name: 'save_job_analysis', arguments: classification })).isError, true, 'stale revision');
    const updated = await run('analyze_job', { jobId });
    assert.equal(updated.source, 'agent');
    assert.equal(updated.lines[0].kind, 'required');
    const insight = await insights();
    assert.deepEqual([insight.source, insight.score], ['agent', analysis.score]);
    const requirements = await review();
    assert.deepEqual([requirements.source, requirements.requirements[0]?.kind], ['agent', 'required']);

    await run('save_portfolio_item', { categoryId: 'skills', name: 'Docker' });
    assert.equal((await insights()).source, 'local');
    assert.equal((await review()).source, 'local');
    assert.equal((await run('analyze_job', { jobId })).source, 'local');
    const stale = await client.callTool({ name: 'save_job_analysis', arguments: { ...classification, revision: updated.revision } });
    assert.equal(stale.isError, true, 'a portfolio change invalidates the previous result and revision');

    const { example } = await run('get_resume_format');
    example.data.sections[0].entries[0].bullets = Array.from({ length: 12 }, (_, index) => ({
      text: `${index + 1}. ${'배포와 운영 절차를 개선했습니다. '.repeat(180)}`,
    }));
    assert.ok(Buffer.byteLength(JSON.stringify(example)) > 64 * 1024);
    const resume = await run('save_resume', { ...example, jobId });
    const detail = await run('get_job', { id: jobId });
    assert.equal(detail.tailoredResumeId, resume.id);
    assert.ok(detail.documents.some(({ id }: { id: string }) => id === resume.id));
    const saved = await run('get_resume', { id: resume.id });
    assert.equal(saved.hasSubmissionPdf, false);
    assert.equal(saved.data.sections[0].entries[0].bullets.length, 12);
    const response = await app.call('GET', `/api/resumes/${resume.id}`);
    assert.deepEqual(await response.json(), saved, 'the browser and agent see the same document');
  });

  test('get_career shares the edited details without the original text or private comments', async (t) => {
    const hooks = await receiver();
    const app = await start(hooks);
    const { client } = await keyClient(app);
    t.after(async () => {
      await client.close();
      await app.close();
      await hooks.close();
    });
    const item = { categoryId: 'projects', name: '정산 개선', comment: '내부 코멘트' };
    const saved = await app.call('POST', '/api/career/items', { ...item, detail: '이전 세부 내용' });
    assert.equal(saved.status, 201);
    const { id } = ((await saved.json()) as CareerGraph).items[0]!;
    const edited = await app.call('POST', `/api/career/items/${id}`, { ...item, detail: '현재 세부 내용' });
    assert.equal(edited.status, 200);
    const graph = (await edited.json()) as CareerGraph;
    const { originalDetail, comment, ...shared } = graph.items[0]!;
    assert.equal(originalDetail, '이전 세부 내용');
    assert.equal(comment, item.comment);
    assert.deepEqual(json(await client.callTool({ name: 'get_career', arguments: {} })), {
      ...graph,
      items: [{ ...shared, revision: portfolioRevision(graph.items[0]!, graph.links) }],
    });
  });

  test('a connection key gets the profile tools and the shared notification tool names', async () => {
    const hooks = await receiver();
    const app = await start(hooks);
    try {
      const { client } = await keyClient(app, 'agent', true);
      const names = (await client.listTools()).tools.map((t) => t.name);
      for (const name of [
        'list_resumes',
        'get_notification_webhook',
        'prepare_grok_webhook',
        'set_notification_webhook',
        'test_notification_webhook',
        'remove_notification_webhook',
        'list_notification_webhook_failures',
        'retry_notification_webhook_delivery',
        'list_unread_activity',
      ]) {
        assert.ok(names.includes(name), name);
      }
      assert.ok(!names.includes('test_grok_webhook'), 'the old name is gone');
      await client.close();
    } finally {
      await app.close();
      await hooks.close();
    }
  });

  test('Grok Bot: prepare → test with replacementId → document events carry the resume id', async () => {
    const hooks = await receiver();
    const app = await start(hooks);
    try {
      const { client } = await keyClient(app, 'agent', true);
      const prepared = json(await client.callTool({ name: 'prepare_grok_webhook', arguments: { url: hooks.url('/grok') } }));
      const tested = json(await client.callTool({ name: 'test_notification_webhook', arguments: { provider: 'grok', replacementId: prepared.replacementId } }));
      assert.equal(tested.status, 200);
      const created = (await (await app.call('POST', '/api/editor/resumes', { title: '알림 확인용' })).json()) as { id: string };
      await app.deliver();
      const hit = hooks.at('/grok').at(-1) as Hit;
      assert.ok(verifyGrokWebhook(hit.headers['x-grokbot-signature'] as string, hit.body, prepared.senderSecret));
      const body = JSON.parse(hit.body);
      assert.deepEqual([body.id, body.type], [created.id, 'document.created'], 'the body id is the resume, as before');
      const unread = json(await client.callTool({ name: 'list_unread_activity', arguments: {} }));
      assert.ok(unread.events.some((e: { id: string }) => e.id === created.id));
      await client.close();
    } finally {
      await app.close();
      await hooks.close();
    }
  });

  test('OpenAI dots: verified events/subscribe, delivery, and revoking the key ends the subscription', async () => {
    const hooks = await receiver();
    const app = await start(hooks);
    try {
      const { client, id } = await keyClient(app, 'agent', true);
      const secret = generateWebhookSecret();
      hooks.reply((hit) => {
        if (!verifyStandardWebhook({ headers: hit.headers as Record<string, string>, body: hit.body, secret })) return { status: 401 };
        const body = JSON.parse(hit.body);
        return { status: 200, body: body.type === 'verification' ? JSON.stringify({ challenge: body.challenge }) : '{}' };
      });
      const any = z.looseObject({});
      const listed = await client.request({ method: 'events/list' }, any);
      assert.ok((listed.events as { name: string }[]).some((e) => e.name === 'document.created'));
      const sub = await client.request(
        { method: 'events/subscribe', params: { name: 'document.created', delivery: { mode: 'webhook', url: hooks.url('/dots'), secret } } },
        any,
      );
      const made = (await (await app.call('POST', '/api/editor/resumes', { title: 'dots 확인' })).json()) as { id: string };
      await app.deliver();
      const dots = hooks.at('/dots').at(-1) as Hit;
      assert.equal(dots.headers['x-mcp-subscription-id'], sub.id);
      const occurrence = JSON.parse(dots.body);
      assert.deepEqual(Object.keys(occurrence).sort(), ['cursor', 'data', 'eventId', 'name', 'timestamp'], 'MCP event occurrence');
      assert.deepEqual([occurrence.name, occurrence.data.id], ['document.created', made.id]);

      hooks.reply(() => ({ status: 200, body: '{"challenge":"wrong"}' }));
      const refused = await client
        .request({ method: 'events/subscribe', params: { name: 'document.created', delivery: { mode: 'webhook', url: hooks.url('/bad'), secret } } }, any)
        .catch((e) => e);
      assert.ok(refused instanceof McpError && refused.code === -32015);
      await client.close();

      assert.equal((await app.call('DELETE', `/api/mcp/keys/${id}`)).status, 204);
      const hooksList = (await (await app.call('GET', '/api/integrations/webhooks')).json()) as { id: string }[];
      assert.ok(!hooksList.some((h) => h.id === sub.id), 'the key’s subscription is gone');
    } finally {
      await app.close();
      await hooks.close();
    }
  });

  test('settings screen API: add, auto-test, pause, history, retry, edit, delete — per profile', async () => {
    const hooks = await receiver();
    const app = await start(hooks);
    try {
      const added = await app.call('POST', '/api/integrations/webhooks', { name: 'CI', url: hooks.url('/std'), events: ['document.created'] });
      assert.equal(added.status, 201);
      const { webhook, secret } = (await added.json()) as { webhook: { id: string; provider: string; lastDelivery: { event: string } }; secret: string };
      assert.equal(webhook.provider, 'standard');
      assert.equal(webhook.lastDelivery.event, 'webhook.test', 'adding sends a test');
      const test = hooks.at('/std')[0] as Hit;
      assert.ok(verifyStandardWebhook({ headers: test.headers as Record<string, string>, body: test.body, secret }));

      const paseo = await app.call('POST', '/api/integrations/webhooks', {
        name: 'Paseo',
        url: hooks.url('/paseo'),
        events: ['document.created'],
        provider: 'paseo',
        secret: 'phk_1',
      });
      const paseoId = ((await paseo.json()) as { webhook: { id: string } }).webhook.id;
      const grok = await app.call('POST', '/api/integrations/webhooks', {
        name: 'Grok',
        url: hooks.url('/grok-hmac'),
        events: ['document.created'],
        provider: 'grok',
        signingMode: 'grok-hmac',
        secret: 'routine-key',
      });
      assert.equal(((await grok.json()) as { webhook: { signingMode: string } }).webhook.signingMode, 'grok-hmac');

      assert.equal((await app.call('PATCH', `/api/integrations/webhooks/${paseoId}`, { enabled: false })).status, 200);
      const created = (await (await app.call('POST', '/api/editor/resumes', { title: '웹훅 확인' })).json()) as { id: string };
      await app.deliver();
      const std = JSON.parse((hooks.at('/std').at(-1) as Hit).body);
      assert.deepEqual([std.type, std.id], ['document.created', created.id]);
      assert.equal(hooks.at('/paseo').length, 1, 'paused: only the test');
      assert.ok(
        verifyGrokWebhook(
          (hooks.at('/grok-hmac').at(-1) as Hit).headers['x-grokbot-signature'] as string,
          (hooks.at('/grok-hmac').at(-1) as Hit).body,
          'routine-key',
        ),
      );
      assert.equal((await app.call('POST', `/api/integrations/webhooks/${paseoId}/test`, {})).status, 409);

      hooks.reply(() => ({ status: 410 }));
      await app.call('POST', '/api/editor/resumes', { title: '실패 확인' });
      await app.deliver();
      const history = (await (await app.call('GET', `/api/integrations/webhooks/${webhook.id}/deliveries`)).json()) as {
        id: string;
        state: string;
        event: string;
      }[];
      const failed = history.find((d) => d.state === 'failed');
      assert.ok(failed && failed.event === 'document.created');
      hooks.reply(() => ({ status: 200 }));
      assert.equal((await app.call('POST', `/api/integrations/webhooks/${webhook.id}/deliveries/${failed.id}/retry`, {})).status, 202);
      await app.deliver();
      const after = (await (await app.call('GET', `/api/integrations/webhooks/${webhook.id}/deliveries`)).json()) as { id: string; state: string }[];
      assert.equal(after.find((d) => d.id === failed.id)?.state, 'delivered');

      const edited = await app.call('PATCH', `/api/integrations/webhooks/${webhook.id}`, { name: 'CI 2', events: ['job.created'] });
      assert.deepEqual(((await edited.json()) as { name: string; events: string[] }).name, 'CI 2');
      assert.equal((await app.call('PATCH', `/api/integrations/webhooks/${webhook.id}`, { url: 'http://127.0.0.1:1/x' })).status, 400);

      // 다른 프로필은 이 웹훅을 보지도 고치지도 못한다.
      await selectExisting(app, '다른 프로필');
      assert.deepEqual(await (await app.call('GET', '/api/integrations/webhooks')).json(), []);
      assert.equal((await app.call('DELETE', `/api/integrations/webhooks/${webhook.id}`)).status, 404);
      await app.call('POST', '/api/profiles/default/select', {});
      assert.equal((await app.call('DELETE', `/api/integrations/webhooks/${webhook.id}`)).status, 204);
    } finally {
      await app.close();
      await hooks.close();
    }
  });

  test('webhooks saved by the previous version keep working after the upgrade', async () => {
    const hooks = await receiver();
    const secret = generateWebhookSecret();
    const app = await start(hooks, {
      before: (dataDir) => {
        // 예전 버전의 표와 행을 미리 만들어 둔다.
        const db = new DatabaseSync(join(dataDir, 'deungyongmun.db'));
        db.exec(`CREATE TABLE IF NOT EXISTS webhook_targets (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, owner_key_id TEXT, name TEXT NOT NULL,
          url TEXT NOT NULL, events TEXT NOT NULL, secret TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'standard',
          signing_mode TEXT NOT NULL DEFAULT 'standard', previous_secret TEXT, overlap_until INTEGER, enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL, expires_at INTEGER, verified_at INTEGER)`);
        const insert = db.prepare(
          'INSERT INTO webhook_targets (id, profile_id, name, url, events, secret, provider, signing_mode, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        );
        insert.run(
          'old-std',
          'default',
          '예전 웹훅',
          hooks.url('/old-std'),
          '["document.created"]',
          secret,
          'standard',
          'standard',
          1,
          '2026-12-08T00:00:00.000Z',
        );
        insert.run(
          'old-paseo',
          'default',
          '예전 Paseo',
          hooks.url('/old-paseo'),
          '["document.created"]',
          'phk_old',
          'paseo',
          'bearer',
          0,
          '2026-12-08T00:00:01.000Z',
        );
        db.close();
      },
    });
    try {
      const list = (await (await app.call('GET', '/api/integrations/webhooks')).json()) as { id: string; name: string; enabled: boolean; provider: string }[];
      assert.deepEqual(list.map((h) => [h.id, h.name, h.enabled, h.provider]).sort(), [
        ['old-paseo', '예전 Paseo', false, 'paseo'],
        ['old-std', '예전 웹훅', true, 'standard'],
      ]);
      await app.call('POST', '/api/editor/resumes', { title: '업그레이드 확인' });
      await app.deliver();
      const hit = hooks.at('/old-std').at(-1) as Hit;
      assert.ok(hit, 'the old webhook still receives events without a new test');
      assert.ok(verifyStandardWebhook({ headers: hit.headers as Record<string, string>, body: hit.body, secret }), 'with its old secret');
      assert.equal(hooks.at('/old-paseo').length, 0, 'a disabled one stays paused');
    } finally {
      await app.close();
      await hooks.close();
    }
  });

  test('OAuth: a registered SDK client named Muse can obtain owner approval but has no Muse marker', async () => {
    const hooks = await receiver();
    const app = await start(hooks, { withOAuth: true });
    try {
      const { state, provider } = sdkProvider(false);
      assert.equal(await auth(provider, { serverUrl: `${app.base}/mcp`, scope: 'deungyongmun offline_access' }), 'REDIRECT');
      const authorize = await fetch(state.authUrl as URL, { redirect: 'manual' });
      assert.equal(authorize.status, 303);
      const consentPath = new URL(authorize.headers.get('location') ?? '').pathname + new URL(authorize.headers.get('location') ?? '').search;
      // Not signed in yet (or coming from another site, where the Strict session cookie is not sent): the login page must
      // remember the request, or the connection ends on the home page.
      const signedOut = await fetch(app.base + consentPath, { redirect: 'manual' });
      const loginUrl = new URL(signedOut.headers.get('location') ?? '', app.base);
      assert.deepEqual([loginUrl.pathname, loginUrl.searchParams.get('next')], ['/login', consentPath]);
      assert.ok((await (await fetch(loginUrl)).text()).includes(`name="next" value="${consentPath}"`));
      for (const next of ['//evil.example/oauth/consent?x', 'https://evil.example/oauth/consent?x', '/oauth/consent/../../api?x', '/settings'])
        assert.doesNotMatch(await (await fetch(`${app.base}/login?${new URLSearchParams({ next })}`)).text(), /name="next"/, next);
      const page = await app.call('GET', consentPath);
      const html = await page.text();
      assert.match(html, /<dd>Muse<\/dd>/);
      assert.ok(!html.includes(MUSE_REQUEST));
      assert.doesNotMatch(html, /name="write"/);
      assert.doesNotMatch(page.headers.get('content-security-policy') ?? '', /form-action/);
      const nonce = /name="nonce" value="([^"]+)"/.exec(html)?.[1] ?? '';
      const request = /name="request" value="([^"]+)"/.exec(html)?.[1] ?? '';

      const forged = await fetch(`${app.base}/oauth/consent`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded', Origin: app.base, cookie: `dym_session=${app.jar.get('dym_session')}` },
        body: new URLSearchParams({ request, nonce, decision: 'allow' }),
      });
      assert.notEqual(forged.status, 303, 'without the approval cookie and profile it is refused');

      const escalated = await app.call('POST', '/oauth/consent', new URLSearchParams({ request, nonce, decision: 'allow', write: '1' }).toString(), {
        'content-type': 'application/x-www-form-urlencoded',
      });
      assert.equal(escalated.status, 400, 'legacy read-only requests cannot approve a write scope');
      const approved = await app.call('POST', '/oauth/consent', new URLSearchParams({ request, nonce, decision: 'allow', platform: 'muse' }).toString(), {
        'content-type': 'application/x-www-form-urlencoded',
      });
      assert.equal(approved.status, 303);
      const code = new URL(approved.headers.get('location') ?? '').searchParams.get('code') ?? '';
      assert.equal(await auth(provider, { serverUrl: `${app.base}/mcp`, authorizationCode: code }), 'AUTHORIZED');
      assert.match(state.tokens!.access_token, /^dym_at_/);

      const client = new Client({ name: 'oauth', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${app.base}/mcp`), { authProvider: provider }));
      assert.ok((await client.listTools()).tools.some((t) => t.name === 'list_resumes'));
      assert.deepEqual(json(await client.callTool({ name: 'get_workspace' })), { profileId: 'default', profile: '나', write: false });
      assert.ok(!(await client.listTools()).tools.some((t) => t.name === 'register_job'));
      await client.close();

      const [grant] = await oauthGrants(app);
      assert.equal(grant.name, 'Muse');
      assert.equal(grant.write, false);
      assert.ok(!Object.hasOwn(grant, 'muse'), 'a client name or consent form field cannot identify the platform');
      assert.equal((await app.call('DELETE', `/api/mcp/oauth/${grant.id}`)).status, 204);
      assert.deepEqual(await oauthGrants(app), []);
      const denied = await fetch(`${app.base}/mcp`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${state.tokens!.access_token}`, 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(denied.status, 401);
      assert.match(denied.headers.get('www-authenticate') ?? '', /resource_metadata=.*error="invalid_token"/);
      const anonymous = await fetch(`${app.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      assert.equal(anonymous.status, 401);
      assert.doesNotMatch(anonymous.headers.get('www-authenticate') ?? '', /error=/, '토큰을 안 보냈으면 오류 코드 없이');
    } finally {
      await app.close();
      await hooks.close();
    }
  });
});

describe('프로필 전용 MCP 주소', () => {
  const metadataUrl = (url: string) => new URL(`/.well-known/oauth-protected-resource${new URL(url).pathname}`, url).href;
  const probe = (url: string, token: string) => fetch(url, { redirect: 'manual', headers: { Authorization: `Bearer ${token}` } });
  const tokenRequest = (app: TestApp, fields: Record<string, string>) =>
    fetch(`${app.base}/token`, { method: 'POST', body: new URLSearchParams({ client_id: museDocument, ...fields }) });

  test('대기 주소의 OAuth 메타데이터가 같은 주소를 가리키며 프로필 생성과 이름 변경 뒤에도 주소가 유지된다', async (t) => {
    const app = await startMuse(t);
    const original = await profileUrl(app);
    const pending = await beginEnrollment(app, { name: '별도 연결', sourceId: 'default' });
    const url = pending.mcpUrl;
    assert.notEqual(url, original);
    const challenge = await fetch(url, { redirect: 'manual' });
    assert.equal(challenge.status, 401);
    assert.ok(challenge.headers.get('www-authenticate')?.includes(`resource_metadata="${metadataUrl(url)}"`));
    const info = await discoverOAuthProtectedResourceMetadata(url);
    assert.equal(info.resource, url);
    assert.deepEqual(info.authorization_servers, [app.base]);
    assert.ok(!JSON.stringify(info).includes(pending.name));
    const impostor = await consentPage(app, false, url);
    assert.equal(impostor.page.status, 403);
    const exchange = await approveEnrollment(app, pending, true, url);
    const token = await exchange();
    await finishEnrollment(app, pending, true);
    const client = await connect(app, 'scoped', token, url);
    t.after(() => client.close());
    assert.deepEqual(json(await client.callTool({ name: 'get_workspace' })), { profileId: pending.id, profile: pending.name, write: true });
    assert.equal((await app.call('PATCH', `/api/profiles/${pending.id}`, { name: '이름 변경' })).status, 200);
    assert.equal(await profileUrl(app), url);
    assert.equal((await app.call('DELETE', `/api/profiles/${pending.id}`, {})).status, 204);
    assert.equal((await probe(url, token)).status, 404);
    assert.equal((await fetch(metadataUrl(url))).status, 404);
  });

  test('다른 프로필이 선택된 경우 주소의 PIN을 확인하고 승인 코드와 갱신 토큰, 접근 토큰을 그 주소에만 허용한다', async (t) => {
    const app = await startMuse(t);
    const shared = `${app.base}/mcp`;
    const url = await profileUrl(app);
    assert.equal((await app.call('PATCH', '/api/profiles/default', { pin: '4268' })).status, 200);
    const other = await selectExisting(app, '현재 선택한 프로필');
    const otherUrl = await profileUrl(app);
    assert.notEqual(url, otherUrl);
    const { state, provider, html } = await consentPage(app, true, url);
    assert.match(html, /프로필 ID default/);
    assert.match(html, /name="pin"/);
    assert.doesNotMatch(html, /현재 선택한 프로필|이어서 연결|기존 프로필 선택/);
    const retry = await (await submitApproval(app, html, true, '0000')).text();
    assert.match(retry, /PIN이 맞지 않습니다/);
    const approved = await submitApproval(app, retry, true, '4268');
    assert.equal(approved.status, 303);
    const code = new URL(approved.headers.get('location')!).searchParams.get('code');
    assert.ok(code);
    assert.equal((await profiles(app)).current, other.id);

    // 다른 전용 주소나 공통 주소를 명시한 요청이 올바른 코드와 갱신 토큰을 소모해선 안 된다.
    const rejectMismatch = async (params: Record<string, string>) => {
      for (const resource of [otherUrl, shared]) {
        const response = await tokenRequest(app, { resource, ...params });
        assert.equal(response.status, 400);
        assert.equal(((await response.json()) as { error: string }).error, 'invalid_target');
      }
    };
    await rejectMismatch({ grant_type: 'authorization_code', code, code_verifier: state.verifier!, redirect_uri: callback });
    assert.equal(await auth(provider, { serverUrl: url, authorizationCode: code }), 'AUTHORIZED');
    const issued = state.tokens!;
    await rejectMismatch({ grant_type: 'refresh_token', refresh_token: issued.refresh_token! });
    assert.equal(await auth(provider, { serverUrl: url }), 'AUTHORIZED');
    const refreshed = state.tokens!.access_token;
    assert.notEqual(refreshed, issued.access_token);
    assert.equal((await probe(url, issued.access_token)).status, 401);
    for (const foreign of [otherUrl, shared]) assert.equal((await probe(foreign, refreshed)).status, 401);
    const client = await connect(app, 'refreshed', refreshed, url);
    t.after(() => client.close());
    assert.deepEqual(json(await client.callTool({ name: 'get_workspace' })), { profileId: 'default', profile: '나', write: true });
    assert.deepEqual(await oauthGrants(app), []);
    assert.equal((await app.call('POST', '/api/profiles/default/select', { pin: '4268' })).status, 200);
    assert.equal((await oauthGrants(app)).length, 1);
  });

  test('코드 교환과 갱신 시 resource를 생략해도 승인한 전용 주소가 유지된다', async (t) => {
    const app = await startMuse(t);
    const url = await profileUrl(app);
    const { state, html } = await consentPage(app, false, url);
    const approved = await submitApproval(app, html, false);
    const code = new URL(approved.headers.get('location')!).searchParams.get('code')!;
    const client_id = state.client!.client_id;
    const response = await tokenRequest(app, { client_id, grant_type: 'authorization_code', code, code_verifier: state.verifier!, redirect_uri: callback });
    assert.equal(response.status, 200);
    const issued = (await response.json()) as OAuthTokens;
    const refresh = await tokenRequest(app, { client_id, grant_type: 'refresh_token', refresh_token: issued.refresh_token! });
    assert.equal(refresh.status, 200);
    const token = ((await refresh.json()) as OAuthTokens).access_token;
    assert.equal((await probe(url, token)).status, 405);
    assert.equal((await probe(`${app.base}/mcp`, token)).status, 401);
  });

  test('공통 주소의 OAuth 승인은 전용 주소로 이전되지 않으며 수동 키는 자기 프로필에서만 동작한다', async (t) => {
    const app = await startMuse(t);
    const url = await profileUrl(app);
    const { provider, serverUrl, html } = await consentPage(app, true);
    const approved = await submitApproval(app, html, true);
    const code = new URL(approved.headers.get('location')!).searchParams.get('code')!;
    assert.equal(await auth(provider, { serverUrl, authorizationCode: code }), 'AUTHORIZED');
    const token = (await provider.tokens())!.access_token;
    assert.equal((await probe(serverUrl, token)).status, 405);
    assert.equal((await probe(url, token)).status, 401);
    const key = await keyClient(app, '프로필 수동 연결', true);
    await key.client.close();
    const client = await connect(app, 'named', key.key, url);
    t.after(() => client.close());
    await selectExisting(app, '다른 연결');
    assert.equal((await probe(await profileUrl(app), key.key)).status, 401);
    assert.deepEqual(json(await client.callTool({ name: 'get_workspace' })), { profileId: 'default', profile: '나', write: true });
  });

  test('등록을 취소하면 주소와 발급된 코드가 모두 무효가 되고 다른 프로필로 연결되지 않는다', async (t) => {
    const app = await startMuse(t);
    const pending = await beginEnrollment(app, { name: '취소할 프로필' });
    const { mcpUrl } = pending;
    const { html, state } = await consentPage(app, true, mcpUrl);
    const approved = await submitApproval(app, html, true);
    const code = new URL(approved.headers.get('location')!).searchParams.get('code')!;
    assert.ok(code);
    assert.equal((await app.call('DELETE', `${enrollmentPath}/${pending.id}`)).status, 204);
    assert.equal((await app.call('POST', '/api/profiles/default/select', {})).status, 200);
    for (const url of [mcpUrl, `${app.base}/mcp/p/${'0'.repeat(32)}`]) {
      assert.equal((await fetch(url, { redirect: 'manual' })).status, 404);
      assert.equal((await fetch(metadataUrl(url), { redirect: 'manual' })).status, 404);
    }
    const stale = await fetch(state.authUrl!, { redirect: 'manual' });
    assert.equal(stale.status, 400);
    assert.equal(((await stale.json()) as { error: string }).error, 'invalid_target');
    const response = await tokenRequest(app, {
      resource: mcpUrl,
      grant_type: 'authorization_code',
      code,
      code_verifier: state.verifier!,
      redirect_uri: callback,
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await oauthGrants(app), []);
    assert.equal(app.hub.list().length, 1);
  });
});

describe('Meta Muse', () => {
  test('신규 프로필은 Muse 토큰 교환 직후부터 사용 가능하며 등록을 시작한 브라우저에서 선택한다', async (t) => {
    const app = await startMuse(t);
    const input = { name: '연결 테스트', color: 'jade', pin: '3579' };
    for (const path of ['/api/profiles', '/api/profiles/default/copy', enrollmentPath]) {
      assert.equal((await app.call('POST', path, input)).status, 409, path);
    }
    const pending = await beginEnrollment(app, input);
    const { id, name } = pending;
    await finishEnrollment(app, pending, false);
    assert.equal((await app.call('POST', `/api/profiles/${id}/select`, { pin: input.pin })).status, 404);
    const exchange = await approveEnrollment(app, pending, true);
    assert.ok(!app.hub.list().some((profile) => profile.id === id));
    const client = await connect(app, 'muse', await exchange());
    t.after(() => client.close());
    assert.deepEqual(json(await client.callTool({ name: 'get_workspace' })), { profileId: id, profile: name, write: true });
    assert.deepEqual(json(await client.callTool({ name: 'list_resumes' })), []);
    assert.deepEqual(
      app.hub.list().filter((profile) => profile.id === id),
      [{ id, name, color: input.color, locked: true, main: false }],
    );
    const otherBrowser = await fetch(`${app.base}${enrollmentPath}/${id}/finish`, {
      method: 'POST',
      headers: { cookie: `dym_session=${app.jar.get('dym_session')}`, Origin: app.base, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.ok(otherBrowser.status >= 400 && otherBrowser.status < 500);
    await finishEnrollment(app, pending, true);
    const grants = await oauthGrants(app);
    assert.deepEqual(
      grants.map(({ muse, write }) => [muse, write]),
      [[true, true]],
    );
    await app.call('POST', '/api/profiles/leave', {});
    assert.equal((await app.call('POST', `/api/profiles/${id}/select`, {})).status, 403);
    assert.equal((await app.call('POST', `/api/profiles/${id}/select`, { pin: input.pin })).status, 200);
  });

  test('다른 브라우저에서 고른 대기는 승인 전까지 현재 프로필과 분리되고, 대상을 바꾸거나 취소한 요청은 승인할 수 없다', async (t) => {
    const app = await startMuse(t);
    const waiting = await beginEnrollment(app, { name: '휴대폰 <테스트>', pin: '3579' });
    const phone = new Map(app.jar);
    app.jar.clear();
    const post = (path: string, fields: Record<string, string>) =>
      app.call('POST', path, new URLSearchParams(fields).toString(), { 'content-type': 'application/x-www-form-urlencoded' });
    await post('/login', { username: 'owner', password: PASSWORD });
    assert.notEqual(app.jar.get('dym_session'), phone.get('dym_session'));
    assert.equal((await app.call('POST', '/api/profiles/default/select', {})).status, 200);
    const fake = await consentPage(app, false);
    assert.ok(!fake.html.includes(waiting.id));
    const { html } = await consentPage(app, true);
    assert.match(html, /휴대폰 &lt;테스트&gt;/);
    assert.ok(!html.includes(phone.get('dym_enrollment')!));
    assert.match(html, /나 프로필로 연결/);
    const submit = (page: string, decision: string, fields: Record<string, string>) =>
      post('/oauth/consent', {
        request: /name="request" value="([^"]+)"/.exec(page)![1]!,
        nonce: /name="nonce" value="([^"]+)"/.exec(page)![1]!,
        decision,
        ...fields,
      });
    const target = { enrollment: waiting.id };
    assert.equal((await submit(html, 'allow', target)).status, 400);
    const approval = await (await submit(html, 'resume', { ...target, pin: '3579' })).text();
    assert.ok(approval.includes(`프로필 ID ${waiting.id}`));
    assert.equal((await submit(approval, 'allow', {})).status, 400);
    assert.equal((await submit(html, 'resume', { ...target, pin: '3579' })).status, 400);
    const view = await profiles(app);
    assert.equal(view.current, 'default');
    assert.equal(view.enrollment, undefined);
    assert.equal((await app.call('DELETE', `${enrollmentPath}/${waiting.id}`)).status, 410);
    const cancelled = await fetch(`${app.base}${enrollmentPath}/${waiting.id}`, {
      method: 'DELETE',
      headers: { origin: app.base, cookie: [...phone].map(([key, value]) => `${key}=${value}`).join('; ') },
    });
    assert.equal(cancelled.status, 204);
    assert.equal((await submit(approval, 'allow', target)).status, 400);
    assert.deepEqual(await oauthGrants(app), []);
    assert.equal(app.hub.list().length, 1);
  });

  test('다른 브라우저에서 복사본의 PIN을 여러 번 틀리면 원본과 같은 대기 시간이 적용된다', async (t) => {
    const app = await startMuse(t);
    assert.equal((await app.call('PATCH', '/api/profiles/default', { pin: '2580' })).status, 200);
    const copy = await beginEnrollment(app, { name: '준비 중인 사본', pin: '2580', sourceId: 'default' });
    app.jar.delete('dym_enrollment');
    let { html } = await consentPage(app, true);
    assert.ok(html.includes(copy.name));
    for (let i = 0; i < 5; i++) {
      const input = new URLSearchParams({
        request: /name="request" value="([^"]+)"/.exec(html)![1]!,
        nonce: /name="nonce" value="([^"]+)"/.exec(html)![1]!,
        decision: 'resume',
        enrollment: copy.id,
        pin: '0000',
      });
      const next = await app.call('POST', '/oauth/consent', input.toString(), { 'content-type': 'application/x-www-form-urlencoded' });
      html = await next.text();
      assert.match(html, /PIN이 맞지 않습니다/);
      assert.doesNotMatch(html, /value="allow"/);
    }
    assert.equal((await app.call('POST', '/api/profiles/default/select', { pin: '2580' })).status, 429);
  });

  test('이름만 Muse인 클라이언트로는 가입할 수 없으며 승인한 뒤 취소해도 프로필이 생기지 않는다', async (t) => {
    const app = await startMuse(t);
    const before = app.hub.list();
    const pending = await beginEnrollment(app, { name: '취소 테스트' });
    const { page, html } = await consentPage(app, false);
    assert.ok(page.status < 500);
    assert.doesNotMatch(html, /name="decision" value="allow"/);
    await finishEnrollment(app, pending, false);
    const exchange = await approveEnrollment(app, pending, true);
    assert.equal((await app.call('DELETE', `${enrollmentPath}/${pending.id}`)).status, 204);
    assert.ok(!(await profiles(app)).enrollment);
    await assert.rejects(exchange, InvalidGrantError);
    assert.deepEqual(app.hub.list(), before);
    assert.equal((await profiles(app)).current, null);
    assert.equal((await app.call('POST', `/api/profiles/${pending.id}/select`, {})).status, 404);
  });

  test('복사본은 별도의 Muse 승인으로 생성되고 원본의 공고만 복제하며 연결과 수정 권한은 따라오지 않는다', async (t) => {
    const app = await startMuse(t);
    const source = await beginEnrollment(app, { name: '원본' });
    const issue = await approveEnrollment(app, source, true);
    const original = await connect(app, 'muse', await issue());
    t.after(() => original.close());
    await finishEnrollment(app, source, true);
    const [initialGrant] = await oauthGrants(app);
    const key = await keyClient(app, '별도 연결', true);
    await key.client.close();
    const posting = { company: '샘플 회사', title: '서버 개발자', description: '서버 개발 업무' };
    const job = await original.callTool({ name: 'register_job', arguments: posting });
    assert.ok(!job.isError, text(job));

    const copy = await beginEnrollment(app, { name: '복사본', sourceId: source.id });
    assert.notEqual(copy.id, source.id);
    await finishEnrollment(app, copy, false);
    const issueReadOnly = await approveEnrollment(app, copy, false);
    const reader = await connect(app, 'muse', await issueReadOnly());
    t.after(() => reader.close());
    assert.deepEqual(json(await reader.callTool({ name: 'get_workspace' })), { profileId: copy.id, profile: copy.name, write: false });
    assert.equal((await reader.callTool({ name: 'register_job', arguments: posting })).isError, true);
    assert.equal(json(await reader.callTool({ name: 'list_jobs' }))[0].id, json(job).id);
    await finishEnrollment(app, copy, true);
    assert.deepEqual(await (await app.call('GET', '/api/mcp/keys')).json(), []);
    const grants = await oauthGrants(app);
    assert.deepEqual(
      grants.map(({ muse, write }) => [muse, write]),
      [[true, false]],
    );
    assert.notEqual(grants[0].id, initialGrant.id);
    assert.equal((await app.call('DELETE', `/api/mcp/oauth/${grants[0].id}`)).status, 204);
    assert.deepEqual(json(await original.callTool({ name: 'get_workspace' })), { profileId: source.id, profile: source.name, write: true });
  });

  test('signs in with a client ID metadata document; the owner is told what to ask, and its checks show in settings', async () => {
    assert.equal(MUSE_REQUEST, pollRequest('등용문'), 'same sentence as hkaimcp');
    const hooks = await receiver();
    const app = await start(hooks, museOptions);
    try {
      const { state, provider } = sdkProvider(true);
      assert.equal(await auth(provider, { serverUrl: `${app.base}/mcp` }), 'REDIRECT');
      assert.equal(state.authUrl?.searchParams.get('client_id'), museDocument);
      const authorize = await fetch(state.authUrl as URL, { redirect: 'manual' });
      const location = new URL(authorize.headers.get('location') ?? '');
      const html = await (await app.call('GET', location.pathname + location.search)).text();
      assert.match(html, /<dd>Meta Muse<\/dd>/);
      assert.match(html, /앱 정보를 올린 곳<\/dt><dd>connectors\.muse\.ai<\/dd>/);
      assert.ok(html.includes(MUSE_REQUEST), 'what to tell Muse');
      assert.match(html, /type="checkbox" name="write" value="1">/, 'write access requires explicit approval');
      const nonce = /name="nonce" value="([^"]+)"/.exec(html)?.[1] ?? '';
      const request = /name="request" value="([^"]+)"/.exec(html)?.[1] ?? '';
      const approval = new URLSearchParams({ request, nonce, decision: 'allow', write: '1' }).toString();
      const other = await selectExisting(app, '다른 탭에서 선택');
      const stale = await app.call('POST', '/oauth/consent', approval, { 'content-type': 'application/x-www-form-urlencoded' });
      assert.equal(stale.status, 400, 'consent cannot silently move to a different profile');
      await app.call('POST', '/api/profiles/default/select', {});
      const approved = await app.call('POST', '/oauth/consent', approval, {
        'content-type': 'application/x-www-form-urlencoded',
      });
      assert.equal(approved.status, 303);
      assert.deepEqual(await oauthGrants(app), [], 'approval alone does not complete the connection');
      const code = new URL(approved.headers.get('location') ?? '').searchParams.get('code') ?? '';
      assert.equal(await auth(provider, { serverUrl: `${app.base}/mcp`, authorizationCode: code }), 'AUTHORIZED');

      const [original] = await oauthGrants(app);
      assert.equal(original.lastPoll, null);
      assert.equal(original.write, true);
      assert.equal(original.muse, true);
      const originalHeaders = { Authorization: `Bearer ${state.tokens!.access_token}` };
      const client = new Client({ name: 'muse', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${app.base}/mcp`), { authProvider: provider }));
      assert.deepEqual(json(await client.callTool({ name: 'get_workspace' })), { profileId: 'default', profile: '나', write: true });
      assert.ok((await client.listTools()).tools.some((t) => t.name === 'save_resume'));
      await client.callTool({ name: 'list_unread_activity', arguments: {} });
      await client.close();
      assert.match((await oauthGrants(app))[0]?.lastPoll ?? '', /^\d{4}-\d\d-\d\dT/, 'shown as 정기 확인');

      // A connection key that polls shows its last check too.
      const { client: polling, id } = await keyClient(app, 'muse-key');
      await polling.callTool({ name: 'list_unread_activity', arguments: {} });
      await polling.close();
      const keys = (await (await app.call('GET', '/api/mcp/keys')).json()) as { id: string; lastPoll: string | null }[];
      assert.match(keys.find((k) => k.id === id)?.lastPoll ?? '', /^\d{4}-/);

      // The same client can obtain an independent read-only grant on another profile.
      await app.call('POST', `/api/profiles/${other.id}/select`, {});
      assert.deepEqual(await oauthGrants(app), []);
      assert.equal((await app.call('DELETE', `/api/mcp/oauth/${original.id}`)).status, 404);
      state.tokens = undefined;
      assert.equal(await auth(provider, { serverUrl: `${app.base}/mcp` }), 'REDIRECT');
      const again = await fetch(state.authUrl as URL, { redirect: 'manual' });
      const next = new URL(again.headers.get('location') ?? '');
      const consent = await (await app.call('GET', next.pathname + next.search)).text();
      assert.ok(consent.includes(`<dd>다른 탭에서 선택<small class="profile-id">프로필 ID ${other.id}</small></dd>`));
      const unchecked = new URLSearchParams({
        request: /name="request" value="([^"]+)"/.exec(consent)?.[1] ?? '',
        nonce: /name="nonce" value="([^"]+)"/.exec(consent)?.[1] ?? '',
        decision: 'allow',
      });
      const read = await app.call('POST', '/oauth/consent', unchecked.toString(), { 'content-type': 'application/x-www-form-urlencoded' });
      const authorizationCode = new URL(read.headers.get('location') ?? '').searchParams.get('code') ?? '';
      assert.equal(await auth(provider, { serverUrl: `${app.base}/mcp`, authorizationCode }), 'AUTHORIZED');
      const [otherGrant] = await oauthGrants(app);
      assert.notEqual(otherGrant.id, original.id);
      assert.equal(otherGrant.write, false);
      assert.equal(otherGrant.muse, true);
      const reader = new Client({ name: 'muse', version: '1' });
      await reader.connect(new StreamableHTTPClientTransport(new URL(`${app.base}/mcp`), { authProvider: provider }));
      assert.deepEqual(json(await reader.callTool({ name: 'get_workspace' })), { profileId: other.id, profile: '다른 탭에서 선택', write: false });
      await reader.close();
      const headers = { Authorization: `Bearer ${state.tokens!.access_token}` };
      assert.equal((await app.call('GET', '/mcp', undefined, headers)).status, 405, 'valid token, POST required');
      assert.equal((await app.call('DELETE', `/api/profiles/${other.id}`, {})).status, 204);
      assert.equal((await app.call('POST', '/mcp', {}, headers)).status, 401);
      await app.call('POST', '/api/profiles/default/select', {});
      const [remaining] = await oauthGrants(app);
      assert.equal(remaining.id, original.id);
      assert.equal(remaining.write, true, 'the original grant is unaffected');
      assert.equal(remaining.muse, true);
      assert.equal((await app.call('DELETE', `/api/mcp/oauth/${original.id}`)).status, 204);
      assert.deepEqual(await oauthGrants(app), []);
      assert.equal((await app.call('POST', '/mcp', {}, originalHeaders)).status, 401);
    } finally {
      await app.close();
      await hooks.close();
    }
  });
});

describe('unread activity per connection', () => {
  test('each key keeps its own place; one reading does not hide events from another; revoking forgets it', async () => {
    const hooks = await receiver();
    const app = await start(hooks);
    try {
      const a = await keyClient(app, 'muse-a', true);
      const b = await keyClient(app, 'muse-b');
      const read = async (c: Awaited<ReturnType<typeof keyClient>>) =>
        (json(await c.client.callTool({ name: 'list_unread_activity', arguments: {} })).events as { id: string }[]).map((e) => e.id);
      // First calls start the places.
      await read(a);
      await read(b);
      const created = (await (await app.call('POST', '/api/editor/resumes', { title: '연결별 확인' })).json()) as { id: string };
      await app.deliver();
      assert.ok((await read(a)).includes(created.id), 'A gets the new event');
      assert.ok((await read(b)).includes(created.id), 'B still gets it after A read it');
      assert.deepEqual(await read(a), [], 'once per connection');
      assert.ok((await a.client.listTools()).tools.some((t) => t.name === 'set_unread_activity_events'));
      // Revoking A forgets its place and last check; B is unaffected.
      const db = (app.hub as unknown as { db: DatabaseSync }).db;
      const rows = (reader: string) => [
        (db.prepare('SELECT COUNT(*) AS n FROM notify_read_positions WHERE reader = ?').get(reader) as { n: number }).n,
        (db.prepare('SELECT COUNT(*) AS n FROM mcp_polls WHERE subscriber = ?').get(reader) as { n: number }).n,
      ];
      assert.deepEqual(rows(`key:${a.id}`), [1, 1]);
      assert.equal((await app.call('DELETE', `/api/mcp/keys/${a.id}`)).status, 204);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(rows(`key:${a.id}`), [0, 0], 'A forgotten');
      assert.deepEqual(rows(`key:${b.id}`), [1, 1], 'B kept');
      const keys = (await (await app.call('GET', '/api/mcp/keys')).json()) as { id: string; lastPoll: string | null }[];
      assert.deepEqual(
        keys.map((k) => [k.id === b.id, Boolean(k.lastPoll)]),
        [[true, true]],
      );
      await a.client.close();
      await b.client.close();
    } finally {
      await app.close();
      await hooks.close();
    }
  });
});
