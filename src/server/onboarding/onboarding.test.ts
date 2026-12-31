import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { validateResume } from '../../shared/resume.js';
import { createApp } from '../app.js';
import { Store } from '../db.js';
import { museSetupState, startMuseSetup } from './index.js';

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

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'dym-onb-'));
  dirs.push(dataDir);
  const store = Store.open(dataDir);
  store.seedIfEmpty();
  const app = createApp({
    config: { host: '127.0.0.1', account: null, dataDir },
    store,
    pdf: { render: async () => Buffer.from('') },
    ai: { complete: async () => ({ text: '', providerId: 'fake', model: null }) },
  });
  const call = (method: string, path: string, body?: unknown) =>
    app.request(`http://127.0.0.1:4747${path}`, {
      method,
      headers: { host: '127.0.0.1:4747', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { store, call };
}

describe('onboarding', () => {
  test('Muse setup accepts only an empty object and finishing twice preserves basics, onboarding status and documents', async (t) => {
    const { store, call } = setup();
    t.after(() => store.close());
    startMuseSetup(store.db);
    await call('PUT', '/api/onboarding/profile', { name: '기본 정보' });
    await call('POST', '/api/onboarding', { start: 'explore' });
    const before = await (await call('GET', '/api/onboarding')).json();
    const resumes = store.listResumes();
    const finish = (body: unknown) => call('POST', '/api/onboarding/muse/finish', body);
    for (const body of [undefined, null, true, '', [], { write: true }]) {
      assert.equal((await finish(body)).status, 400);
      assert.equal(museSetupState(store.db), 'pending');
    }
    assert.equal((await finish({})).status, 204);
    assert.equal(museSetupState(store.db), 'seen');
    assert.equal((await finish({})).status, 204);
    assert.deepEqual(await (await call('GET', '/api/onboarding')).json(), before);
    assert.deepEqual(store.listResumes(), resumes);
    await call('DELETE', '/api/onboarding');
    assert.equal(museSetupState(store.db), 'seen');
  });

  test('starts not done, with only the sample resume', async () => {
    const { call } = setup();
    const s = await (await call('GET', '/api/onboarding')).json();
    assert.deepEqual(s, { done: false, profile: null, hasOwnResume: false });
  });

  test('write: saves profile, creates a starter resume, removes the untouched sample', async () => {
    const { call, store } = setup();
    const res = await call('POST', '/api/onboarding', {
      start: 'write',
      removeSample: true,
      basics: { name: ' 홍길동 ', headline: '백엔드 개발자', email: 'a@b.c', links: ['github.com/hong', ' ', 3] },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.removedSample, true);
    const list = store.listResumes();
    assert.deepEqual(
      list.map((r) => r.title),
      ['홍길동 이력서'],
    );
    const r = store.getResume(body.resume.id)!;
    assert.equal(validateResume(r.data), null);
    assert.deepEqual(r.data.basics, { name: '홍길동', headline: '백엔드 개발자', email: 'a@b.c', links: ['github.com/hong'] });
    assert.ok(r.data.sections.length >= 4);
    const s = await (await call('GET', '/api/onboarding')).json();
    assert.equal(s.done, true);
    assert.equal(s.profile.name, '홍길동');

    // 이후 「새 이력서」에도 기본 정보가 들어간다.
    const created = await (await call('POST', '/api/editor/resumes', { title: '두 번째' })).json();
    assert.equal(created.data.basics.name, '홍길동');
  });

  test('write requires a name', async () => {
    const { call } = setup();
    const res = await call('POST', '/api/onboarding', { start: 'write', basics: { name: '  ' } });
    assert.equal(res.status, 400);
  });

  test('edits reusable profile basics without creating or rewriting resumes', async () => {
    const { call, store } = setup();
    const before = store.listResumes();
    const basics = { name: '새 프로필', email: 'test@example.com', links: ['https://example.com'] };
    const result = await call('PUT', '/api/onboarding/profile', basics);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), basics);
    assert.deepEqual(store.listResumes(), before);
    assert.deepEqual((await (await call('GET', '/api/onboarding')).json()).profile, basics);
    const created = await (await call('POST', '/api/editor/resumes', { title: '기본 정보로 새 이력서' })).json();
    assert.deepEqual(created.data.basics, basics);
    assert.equal((await call('PUT', '/api/onboarding/profile', { name: ' ' })).status, 400);
    assert.deepEqual((await (await call('GET', '/api/onboarding')).json()).profile, basics);
  });

  test('edited sample is kept even when asked to remove it', async () => {
    const { call, store } = setup();
    const sample = store.listResumes()[0]!;
    const r = store.getResume(sample.id)!;
    r.data.basics.name = '고친 이름';
    store.updateResume(sample.id, sample.title, r.data);
    const body = await (await call('POST', '/api/onboarding', { start: 'import', removeSample: true })).json();
    assert.equal(body.removedSample, false);
    assert.equal(store.listResumes().length, 1);
  });

  test('explore keeps the sample; delete resets', async () => {
    const { call, store } = setup();
    await call('POST', '/api/onboarding', { start: 'explore', removeSample: true });
    assert.equal(store.listResumes().length, 1);
    assert.equal((await call('DELETE', '/api/onboarding')).status, 204);
    assert.equal((await (await call('GET', '/api/onboarding')).json()).done, false);
  });

  test('rejects an unknown start', async () => {
    const { call } = setup();
    assert.equal((await call('POST', '/api/onboarding', { start: 'nope' })).status, 400);
  });
});
