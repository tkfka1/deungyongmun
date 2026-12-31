import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { sqliteStore } from 'hkaimcp/oauth';
import { AiManager } from './ai/manager.js';
import { createApp } from './app.js';
import { Store } from './db.js';
import type { ProfilePlan } from './profileEnrollment.js';
import { DEFAULT_PROFILE, ProfileHub } from './profiles.js';

type HubInternals = {
  plan(body: object, sourceId?: string): ProfilePlan | { error: string };
  createProfile(plan: ProfilePlan, saveGrant?: () => void): void;
};

// Muse가 필요한 모드에서는 Muse 토큰 교환이 프로필을 만든다(전체 흐름은 mcp-integration.test.ts).
// 여기서는 토큰 교환이 부르는 마지막 단계만 직접 부른다.
function enroll(hub: ProfileHub, body: { name: string; pin?: string; color?: string }, sourceId?: string) {
  const internals = hub as unknown as HubInternals;
  const plan = internals.plan(body, sourceId);
  if ('error' in plan) throw new Error(plan.error);
  internals.createProfile(plan, () => {});
  return plan;
}

const dirs: string[] = [];
// Windows는 열려 있는 SQLite 파일을 지우지 못한다. 임시 폴더라 남아도 괜찮으니 거기서만 넘어간다.
after(() =>
  dirs.forEach((d) => {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch (err) {
      if (process.platform !== 'win32') throw err;
    }
  }),
);

function setup(options: { agentMode?: boolean; dataDir?: string } = {}) {
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), 'dym-prof-'));
  if (!options.dataDir) dirs.push(dataDir);
  const store = Store.open(dataDir);
  store.seedIfEmpty();
  const config = { host: '127.0.0.1', account: null, dataDir };
  const pdf = { render: async () => Buffer.from('') };
  const ai = options.agentMode ? undefined : new AiManager(store.db, () => null);
  const hub = new ProfileHub({ config, store, pdf, ai, createApp: (s, publish) => createApp({ config, store: s, pdf, ai, publish }) });
  const app = hub.root();
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown, profileId?: string) => {
    const res = await app.request(`http://127.0.0.1:4747${path}`, {
      method,
      headers: {
        host: '127.0.0.1:4747',
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
        ...(profileId ? { 'X-Dym-Profile': profileId } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set?.startsWith('dym_profile=')) cookie = set.split(';')[0]!.endsWith('=') ? '' : set.split(';')[0]!;
    return res;
  };
  const close = () => {
    hub.close();
    store.close();
  };
  return { hub, call, dataDir, close, setCookie: (v: string) => (cookie = v) };
}

describe('profiles', () => {
  test('only new agent profiles see Muse setup, even after restart and when copying an unfinished profile', async (t) => {
    const old = setup();
    const existing = await (await old.call('POST', '/api/profiles', { name: '기존' })).json();
    assert.equal('museSetup' in (await (await old.call('GET', '/api/profiles')).json()), false);
    old.close();

    const agent = setup({ agentMode: true, dataDir: old.dataDir });
    assert.equal((await agent.call('POST', '/api/profiles', { name: '연결 없이' })).status, 409);
    assert.equal((await agent.call('POST', `/api/profiles/${existing.id}/copy`, { name: '연결 없이 복사' })).status, 409);
    const fresh = enroll(agent.hub, { name: '신규', pin: '1234' });
    assert.equal((await agent.call('POST', `/api/profiles/${fresh.id}/select`, { pin: '1234' })).status, 200);
    const selected = await (await agent.call('GET', '/api/profiles')).json();
    assert.equal(selected.current, fresh.id);
    assert.equal(selected.museSetup, 'pending');
    assert.deepEqual(await (await agent.call('GET', '/api/resumes')).json(), []);
    assert.deepEqual(await (await agent.call('GET', '/api/onboarding')).json(), { done: false, profile: null, hasOwnResume: false });
    const copy = enroll(agent.hub, { name: '복사', pin: '1234' }, fresh.id);
    agent.close();

    const { call, close } = setup({ agentMode: true, dataDir: old.dataDir });
    t.after(close);
    const state = async () => (await call('GET', '/api/profiles')).json();
    const gate = await state();
    assert.equal(gate.current, null);
    assert.equal('museSetup' in gate, false);
    assert.equal(
      gate.profiles.some((p: object) => 'museSetup' in p),
      false,
    );
    for (const id of [DEFAULT_PROFILE, existing.id, copy.id, fresh.id]) {
      assert.equal((await call('POST', `/api/profiles/${id}/select`, { pin: '1234' })).status, 200);
      const current = await state();
      assert.equal(current.current, id);
      if (id === fresh.id) assert.equal(current.museSetup, 'pending');
      else assert.equal('museSetup' in current, false);
    }
  });

  test('finishing Muse setup is scoped to the selected profile and cannot grant or remove an MCP connection', async (t) => {
    const { hub, call, close } = setup({ agentMode: true });
    t.after(close);
    const finish = '/api/onboarding/muse/finish';
    const state = async () => (await call('GET', '/api/profiles')).json();
    assert.equal((await call('POST', finish, {})).status, 409);
    const first = enroll(hub, { name: '첫째' });
    const second = enroll(hub, { name: '둘째' });
    assert.equal((await call('POST', `/api/profiles/${second.id}/select`, {})).status, 200);
    assert.equal((await call('POST', finish, {}, first.id)).status, 409);
    assert.equal((await state()).museSetup, 'pending');
    assert.equal((await call('POST', finish, {}, second.id)).status, 204);
    assert.equal((await state()).museSetup, 'seen');
    assert.deepEqual(await (await call('GET', '/api/mcp/keys')).json(), []);

    await call('POST', `/api/profiles/${first.id}/select`, {});
    assert.equal((await state()).museSetup, 'pending');
    assert.equal((await call('POST', '/api/mcp/keys', { name: '연결', write: false })).status, 201);
    const keys = await (await call('GET', '/api/mcp/keys')).json();
    assert.equal((await call('POST', finish, {}, first.id)).status, 204);
    assert.deepEqual(await (await call('GET', '/api/mcp/keys')).json(), keys);
    assert.equal((await state()).museSetup, 'seen');
  });

  // 연결 없이 바로 만드는 이전 모드로 검사한다. Muse 토큰 교환도 같은 createProfile을 거친다.
  test('a failed profile initialization leaves no profile, directory or cookie behind', async (t) => {
    const { hub, call, close, dataDir } = setup();
    t.after(close);
    await call('POST', '/api/profiles', { name: '기존' });
    const before = await (await call('GET', '/api/profiles')).json();
    const create = () => call('POST', '/api/profiles', { name: '신규' });
    const checkFailed = async () => {
      const result = await create();
      assert.equal(result.status, 500);
      assert.equal(result.headers.get('set-cookie'), null);
      assert.deepEqual(await (await call('GET', '/api/profiles')).json(), before);
      assert.deepEqual(readdirSync(join(dataDir, 'profiles')), [before.current]);
    };
    const open = t.mock.method(Store, 'open', () => {
      throw new Error('synthetic failure');
    });
    await checkFailed();
    open.mock.restore();
    const db = hub.storeFor(DEFAULT_PROFILE).db;
    db.exec("CREATE TRIGGER reject_profile BEFORE INSERT ON profiles BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
    await checkFailed();
    db.exec('DROP TRIGGER reject_profile');
    assert.equal((await create()).status, 201);
  });

  test('profile copies exclude shared notification, OAuth, MCP and provider data', async (t) => {
    const { hub, call } = setup();
    const source = hub.storeFor(DEFAULT_PROFILE);
    t.after(() => {
      hub.close();
      source.close();
    });
    hub.appFor(DEFAULT_PROFILE);
    sqliteStore(source.db);
    source.db.exec(`
      INSERT INTO notify_targets (id, owner, kind, verified, data) VALUES ('hook', 'other', 'webhook', 0, '{"secret":"sample-hook-secret"}');
      INSERT INTO oauth_clients (id, data) VALUES ('client', '{"name":"sample-client"}');
      INSERT INTO mcp_polls VALUES ('subscriber', 'default', '2025-01-01');
      INSERT INTO app_settings VALUES ('profile.basics', '{"name":"테스트"}');
    `);
    const response = await call('POST', '/api/profiles/default/copy', { name: '복사본' });
    assert.equal(response.status, 201);
    const copy = hub.storeFor((await response.json()).id);
    const sharedTables = copy.db
      .prepare(`
      SELECT name FROM sqlite_schema WHERE type = 'table'
        AND (name GLOB 'notify_*' OR name GLOB 'oauth_*' OR name GLOB 'mcp_*' OR name GLOB 'webhook_*' OR name IN ('profiles', 'ai_providers'))
    `)
      .all();
    assert.deepEqual(sharedTables, []);
    assert.equal(readFileSync(copy.path).includes('sample-hook-secret'), false);
    assert.deepEqual(
      copy.db
        .prepare('SELECT key, value FROM app_settings')
        .all()
        .map((row) => [row.key, row.value]),
      [['profile.basics', '{"name":"테스트"}']],
    );
    assert.deepEqual(copy.listResumes(), source.listResumes());
    assert.ok(source.db.prepare("SELECT 1 FROM notify_targets WHERE id = 'hook'").get());
    assert.ok(source.db.prepare("SELECT 1 FROM oauth_clients WHERE id = 'client'").get());
    assert.ok(source.db.prepare("SELECT 1 FROM mcp_polls WHERE subscriber = 'subscriber'").get());
  });

  test('the profile hub disables storage of profile lists, integration settings and nested app responses', async (t) => {
    const { hub, call } = setup();
    t.after(() => hub.close());
    await call('POST', '/api/profiles/default/select', {});
    for (const path of ['/api/profiles', '/api/mcp/keys', '/api/mcp/oauth', '/api/resumes', '/api/career']) {
      const response = await call('GET', path);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get('cache-control'), 'private, no-store', path);
    }
  });

  test('copying a locked profile requires its PIN and the copy stays locked', async () => {
    const { hub, call } = setup();
    const source = await (await call('POST', '/api/profiles', { name: '잠금 원본', pin: '1234' })).json();
    const url = `/api/profiles/${source.id}/copy`;
    assert.equal((await call('POST', url, { name: '스냅샷' })).status, 403);
    const response = await call('POST', url, { name: '스냅샷', pin: '1234' });
    assert.equal(response.status, 201);
    const snapshot = await response.json();
    assert.equal(snapshot.locked, true);
    assert.equal(snapshot.color, source.color);
    assert.equal((await call('POST', `/api/profiles/${snapshot.id}/select`, { pin: '0000' })).status, 403);
    assert.equal((await call('POST', `/api/profiles/${snapshot.id}/select`, { pin: '1234' })).status, 200);
    hub.close();
  });

  test('starts with one default profile; data API needs a chosen profile', async () => {
    const { call } = setup();
    const s = await (await call('GET', '/api/profiles')).json();
    assert.equal(s.profiles.length, 1);
    assert.equal(s.profiles[0].id, DEFAULT_PROFILE);
    assert.equal(s.current, null);
    const r = await call('GET', '/api/resumes');
    assert.equal(r.status, 409);
    assert.equal((await r.json()).code, 'profile_required');
    // AI 연결 설정은 프로필 없이도 본다.
    assert.equal((await call('GET', '/api/ai/providers')).status, 200);
  });

  test('profiles keep separate resumes and jobs', async () => {
    const { call } = setup();
    assert.equal((await call('POST', `/api/profiles/${DEFAULT_PROFILE}/select`, {})).status, 200);
    const mine = await (await call('GET', '/api/resumes')).json();
    assert.equal(mine.length, 1, 'default profile keeps the existing data');

    const created = await call('POST', '/api/profiles', { name: '동생', color: 'jade' });
    assert.equal(created.status, 201);
    const sister = await created.json();
    // 만들면 바로 그 프로필로 들어간다. 새 프로필은 비어 있다.
    assert.deepEqual(await (await call('GET', '/api/resumes')).json(), []);
    await call('POST', '/api/editor/resumes', { title: '동생 이력서' });
    await call('POST', '/api/jobs', { company: '가나다', title: '개발자', description: 'Kotlin' });
    assert.equal((await (await call('GET', '/api/jobs')).json()).length, 1);

    await call('POST', `/api/profiles/${DEFAULT_PROFILE}/select`, {});
    const back = await (await call('GET', '/api/resumes')).json();
    assert.deepEqual(
      back.map((r: { title: string }) => r.title),
      ['예시 이력서 (가상 인물)'],
    );
    assert.equal((await (await call('GET', '/api/jobs')).json()).length, 0);

    await call('POST', `/api/profiles/${sister.id}/select`, {});
    assert.equal((await (await call('GET', '/api/resumes')).json())[0].title, '동생 이력서');
  });

  test('PIN guards selection; wrong PINs are throttled', async () => {
    const { call } = setup();
    assert.equal((await call('POST', '/api/profiles', { name: '잠금', pin: '12a4' })).status, 400);
    const p = await (await call('POST', '/api/profiles', { name: '잠금', pin: '1234' })).json();
    assert.equal(p.locked, true);
    await call('POST', '/api/profiles/leave');
    assert.equal((await call('POST', `/api/profiles/${p.id}/select`, {})).status, 403);
    assert.equal((await call('POST', `/api/profiles/${p.id}/select`, { pin: '1234' })).status, 200);
    for (let i = 0; i < 4; i++) await call('POST', `/api/profiles/${p.id}/select`, { pin: '0000' });
    assert.equal((await call('POST', `/api/profiles/${p.id}/select`, { pin: '0000' })).status, 403);
    assert.equal((await call('POST', `/api/profiles/${p.id}/select`, { pin: '1234' })).status, 429, 'locked out after 5 wrong tries');
    // PIN 바꾸기와 지우기는 지금 PIN이 필요하다.
    assert.equal((await call('PATCH', `/api/profiles/${p.id}`, { pin: '' })).status, 429);
  });

  test('a forged or foreign profile cookie is refused', async () => {
    const { call, setCookie, hub } = setup();
    const p = await (await call('POST', '/api/profiles', { name: '남', pin: '4321' })).json();
    setCookie(`dym_profile=${p.id}.forged`);
    assert.equal((await call('GET', '/api/resumes')).status, 409);
    setCookie(`dym_profile=${hub.sign('nope')}`);
    assert.equal((await call('GET', '/api/resumes')).status, 409);
  });

  test('rename, recolor; delete removes the data; default cannot be deleted', async () => {
    const { call, dataDir } = setup();
    const p = await (await call('POST', '/api/profiles', { name: '임시' })).json();
    const patched = await (await call('PATCH', `/api/profiles/${p.id}`, { name: '바꾼 이름', color: 'violet' })).json();
    assert.equal(patched.name, '바꾼 이름');
    assert.equal(patched.color, 'violet');
    assert.equal((await call('POST', '/api/profiles', { name: '바꾼 이름' })).status, 409);
    assert.ok(existsSync(join(dataDir, 'profiles', p.id)));
    assert.equal((await call('DELETE', `/api/profiles/${p.id}`, {})).status, 204);
    assert.ok(!existsSync(join(dataDir, 'profiles', p.id)));
    assert.equal((await call('GET', '/api/resumes')).status, 409, 'deleted profile cookie no longer works');
    assert.equal((await call('DELETE', `/api/profiles/${DEFAULT_PROFILE}`, {})).status, 400);
  });

  test('invalid profile changes leave all stored settings intact', async () => {
    const { call } = setup();
    const original = await (await call('POST', '/api/profiles', { name: '원래 이름', color: 'jade' })).json();
    const path = `/api/profiles/${original.id}`;
    assert.equal((await call('PATCH', path, { name: '새 이름', color: 'invalid' })).status, 400);
    assert.equal((await call('PATCH', path, { name: '새 이름', color: 'gold', pin: 'invalid' })).status, 400);
    const { profiles } = await (await call('GET', '/api/profiles')).json();
    assert.deepEqual(
      profiles.find((p: { id: string }) => p.id === original.id),
      original,
    );
  });

  test('default profile name comes from the saved basics', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'dym-prof-'));
    dirs.push(dataDir);
    const store = Store.open(dataDir);
    store.db.exec('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    store.db.prepare("INSERT INTO app_settings (key, value) VALUES ('profile.basics', ?)").run(JSON.stringify({ name: '홍길동', links: [] }));
    const config = { host: '127.0.0.1', account: null, dataDir };
    const ai = { complete: async () => ({ text: '', providerId: 'f', model: null }) };
    const hub = new ProfileHub({
      config,
      store,
      pdf: { render: async () => Buffer.from('') },
      ai,
      createApp: (s) => createApp({ config, store: s, pdf: { render: async () => Buffer.from('') }, ai }),
    });
    assert.equal(hub.list()[0]!.name, '홍길동');
  });
});
