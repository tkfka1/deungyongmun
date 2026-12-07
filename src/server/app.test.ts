import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { renderResumeHtml } from '../shared/render.js';
import { collectItems, validateResume } from '../shared/resume.js';
import { sampleResume } from '../shared/sample.js';
import { createApp } from './app.js';
import { isLoopbackHost, parseArgs, resolveConfig } from './config.js';
import { Store } from './db.js';

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'dym-test-'));
  dirs.push(d);
  return d;
};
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

const fakePdf = { render: async () => Buffer.from('%PDF-fake') };
const fakeAi = { complete: async () => ({ text: '', providerId: 'fake', model: null }) };

function setup(host: string, token: string | null) {
  const dataDir = tempDir();
  const store = Store.open(dataDir);
  store.seedIfEmpty();
  const app = createApp({ config: { host, token, dataDir }, store, pdf: fakePdf, ai: fakeAi });
  const id = store.listResumes()[0]!.id;
  return { app, store, id };
}

describe('config', () => {
  test('parseArgs reads flags', () => {
    assert.deepEqual(parseArgs(['--host', '0.0.0.0', '--port=8080', '--data-dir', '/x']), {
      host: '0.0.0.0',
      port: 8080,
      dataDir: '/x',
    });
    assert.throws(() => parseArgs(['--port', '99999']), /포트/);
    assert.throws(() => parseArgs(['--nope']), /알 수 없는 옵션/);
  });

  test('isLoopbackHost', () => {
    for (const h of ['127.0.0.1', 'localhost', '::1', '[::1]', '127.1.2.3']) assert.ok(isLoopbackHost(h), h);
    for (const h of ['0.0.0.0', '192.168.1.5', '::', 'example.com']) assert.ok(!isLoopbackHost(h), h);
  });

  test('loopback has no token by default', () => {
    const c = resolveConfig({ dataDir: tempDir() }, {});
    assert.equal(c.host, '127.0.0.1');
    assert.equal(c.port, 4747);
    assert.equal(c.token, null);
  });

  test('0.0.0.0 generates and persists a token file with 0600', () => {
    const dataDir = tempDir();
    const a = resolveConfig({ host: '0.0.0.0', dataDir }, {});
    assert.ok(a.token && a.token.length >= 16);
    assert.equal(a.tokenGenerated, true);
    const file = join(dataDir, 'auth-token');
    assert.equal(readFileSync(file, 'utf8').trim(), a.token);
    // Windows에는 POSIX 파일 권한이 없다.
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    const b = resolveConfig({ host: '0.0.0.0', dataDir }, {});
    assert.equal(b.token, a.token);
    assert.equal(b.tokenGenerated, false);
  });

  test('short explicit token is rejected', () => {
    assert.throws(() => resolveConfig({ host: '0.0.0.0', dataDir: tempDir(), token: 'short' }, {}), /16자/);
  });
});

describe('resume', () => {
  test('sample is valid and ids are unique', () => {
    assert.equal(validateResume(sampleResume), null);
    assert.ok(collectItems(sampleResume).size >= 10);
  });

  test('duplicate ids are rejected', () => {
    const bad = structuredClone(sampleResume);
    bad.sections[0]!.entries[0]!.bullets[1]!.id = bad.sections[0]!.entries[0]!.bullets[0]!.id;
    assert.match(validateResume(bad)!, /중복/);
  });

  test('render escapes html and tags items', () => {
    const r = structuredClone(sampleResume);
    r.basics.name = '<script>alert(1)</script>';
    const html = renderResumeHtml(r, { fontBase: '/fonts/' });
    assert.ok(!html.includes('<script>alert'));
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(html.includes('data-item="b-paynote-1"'));
    assert.ok(html.includes('href="/fonts/400.css"'));
  });
});

describe('http: loopback', () => {
  const { app, id } = setup('127.0.0.1', null);
  const req = (path: string, init: RequestInit = {}, host = '127.0.0.1:4747') =>
    app.request(`http://${host}${path}`, { ...init, headers: { host, ...init.headers } });

  test('api works without auth', async () => {
    const res = await req('/api/resumes');
    assert.equal(res.status, 200);
    assert.equal((await res.json()).length, 1);
  });

  test('foreign Host header is rejected (DNS rebinding)', async () => {
    const res = await req('/api/resumes', {}, 'evil.example:4747');
    assert.equal(res.status, 403);
  });

  test('cross-origin write is rejected', async () => {
    const res = await req(`/api/resumes/${id}/annotations/b-paynote-1`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ comment: 'x' }),
    });
    assert.equal(res.status, 403);
  });

  test('non-json write is rejected', async () => {
    const res = await req(`/api/resumes/${id}/annotations/b-paynote-1`, {
      method: 'PUT',
      headers: { 'content-type': 'text/plain' },
      body: '{}',
    });
    assert.equal(res.status, 415);
  });

  test('annotation round trip', async () => {
    const put = await req(`/api/resumes/${id}/annotations/b-paynote-1`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4747' },
      body: JSON.stringify({ comment: '규모가 보이게' }),
    });
    assert.equal(put.status, 200);
    const list = await (await req(`/api/resumes/${id}/annotations`)).json();
    assert.equal(list.length, 1);
    assert.equal(list[0].comment, '규모가 보이게');
    const unknown = await req(`/api/resumes/${id}/annotations/nope`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(unknown.status, 400);
    const del = await req(`/api/resumes/${id}/annotations/b-paynote-1`, { method: 'DELETE' });
    assert.equal(del.status, 204);
  });

  test('pdf endpoint returns pdf with korean filename', async () => {
    const res = await req(`/api/resumes/${id}/pdf`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/pdf');
    assert.match(res.headers.get('content-disposition')!, /filename\*=UTF-8''%EA%B9%80/);
  });

  test('invalid resume update is rejected', async () => {
    const res = await req(`/api/resumes/${id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 't', data: { version: 1 } }),
    });
    assert.equal(res.status, 400);
  });

  test('fonts are served and path traversal is blocked', async () => {
    const ok = await req('/fonts/400.css');
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /Noto Sans KR/);
    const bad = await req('/fonts/..%2F..%2Fpackage.json');
    assert.equal(bad.status, 404);
  });
});

describe('http: token required (0.0.0.0)', () => {
  const token = 'test-token-0123456789abcdef';
  const { app } = setup('0.0.0.0', token);
  const host = '192.168.1.105:4747';
  const req = (path: string, init: RequestInit = {}) =>
    app.request(`http://${host}${path}`, { ...init, headers: { host, ...init.headers }, redirect: 'manual' });

  test('api without token is 401, page redirects to login', async () => {
    assert.equal((await req('/api/resumes')).status, 401);
    const page = await req('/');
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), '/login');
  });

  const login = (candidate: string) =>
    req('/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: candidate }),
    });

  test('wrong token is rejected', async () => {
    assert.equal((await login('wrong')).status, 401);
    assert.equal((await req('/api/resumes', { headers: { authorization: 'Bearer wrong' } })).status, 401);
  });

  test('bearer token works', async () => {
    assert.equal((await req('/api/resumes', { headers: { authorization: `Bearer ${token}` } })).status, 200);
  });

  test('login sets HttpOnly cookie that grants access', async () => {
    const urlLogin = await req(`/login?token=${token}`);
    assert.equal(urlLogin.status, 200);
    assert.equal(urlLogin.headers.get('set-cookie'), null);
    const res = await login(token);
    assert.equal(res.status, 302);
    const cookie = res.headers.get('set-cookie')!;
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.ok(!cookie.includes(token), 'cookie must not contain raw token');
    const value = cookie.split(';')[0]!;
    assert.equal((await req('/api/resumes', { headers: { cookie: value } })).status, 200);
  });

  test('login form with Origin: null is accepted only when the browser says same-origin', async () => {
    const form = (extra: Record<string, string>) =>
      req('/login', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'null', ...extra },
        body: `token=${token}`,
      });
    assert.equal((await form({ 'sec-fetch-site': 'same-origin' })).status, 302);
    assert.equal((await form({ 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await form({})).status, 403);
  });
});

describe('web index', () => {
  test('index.html is revalidated so a new deploy shows up without a hard refresh', async () => {
    const webDir = tempDir();
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><div id="root"></div>');
    const dataDir = tempDir();
    const store = Store.open(dataDir);
    const app = createApp({ config: { host: '127.0.0.1', token: null, dataDir }, store, pdf: fakePdf, ai: fakeAi, webDir });
    for (const path of ['/', '/anything']) {
      const res = await app.request(`http://127.0.0.1:4747${path}`, { headers: { host: '127.0.0.1:4747' } });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-cache');
    }
  });
});
