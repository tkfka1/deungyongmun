import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { renderResumeHtml } from '../shared/render.js';
import { collectItems, validateResume } from '../shared/resume.js';
import { sampleResume } from '../shared/sample.js';
import { createApp } from './app.js';
import { isLoopbackHost, makeAccount, parseArgs, resolveConfig, type Account } from './config.js';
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

function setup(host: string, account: Account | null) {
  const dataDir = tempDir();
  const store = Store.open(dataDir);
  store.seedIfEmpty();
  const app = createApp({ config: { host, account, dataDir }, store, pdf: fakePdf, ai: fakeAi });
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

  test('loopback has no account by default', () => {
    const c = resolveConfig({ dataDir: tempDir() }, {});
    assert.equal(c.host, '127.0.0.1');
    assert.equal(c.port, 4747);
    assert.equal(c.account, null);
  });

  test('network setup generates a protected password file and leaves old tokens unused', () => {
    const dataDir = tempDir();
    writeFileSync(join(dataDir, 'auth-token'), 'previous-token-for-test');
    const a = resolveConfig({ host: '0.0.0.0', dataDir }, {});
    assert.equal(a.account?.username, 'admin');
    const file = join(dataDir, 'auth-password');
    assert.equal(a.passwordFile, file);
    const password = readFileSync(file, 'utf8').trim();
    assert.ok(password.length >= 12);
    assert.notEqual(password, 'previous-token-for-test');
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(resolveConfig({ host: '0.0.0.0', dataDir }, {}).passwordFile, file);
    assert.equal(readFileSync(file, 'utf8').trim(), password);
  });

  test('short password in configured file is rejected', () => {
    const dataDir = tempDir();
    const passwordFile = join(dataDir, 'configured-password');
    writeFileSync(passwordFile, '123');
    assert.throws(() => resolveConfig({ host: '0.0.0.0', dataDir }, { DYM_PASSWORD_FILE: passwordFile }), /4~256자/);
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

  test('profile JSON, exports and PDF downloads are never cached', async () => {
    for (const path of ['/api/resumes', `/api/resumes/${id}`, `/api/editor/resumes/${id}/export`, `/api/resumes/${id}/pdf`]) {
      const res = await req(path);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get('cache-control'), 'private, no-store', path);
    }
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

  test('saves a full career draft with its relationships and accepts a retry', async () => {
    const items = Array.from({ length: 30 }, (_, i) => ({ kind: 'projects', name: `프로젝트 ${i + 1}`, detail: `자료 ${i + 1}` }));
    const links = items.flatMap((_, from) => [
      { from, to: (from + 1) % items.length, label: '같은 기술 사용' },
      { from, to: (from + 2) % items.length, label: '같은 환경 사용' },
    ]);
    const write = () =>
      req('/api/career/memos', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '내 경력 일괄 정리', draft: { items, links } }),
      });
    const first = await write();
    assert.equal(first.status, 201);
    const graph = await first.json();
    assert.equal(graph.items.length, items.length);
    assert.equal(graph.links.length, links.length);
    assert.deepEqual(await (await write()).json(), graph);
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

  test('submission PDF is downloaded unchanged and remains separate from the editable document', async () => {
    const { app: pdfApp, store, id: docId } = setup('127.0.0.1', null);
    try {
      const req = (path: string, method = 'GET', payload?: unknown) =>
        pdfApp.request(`http://127.0.0.1:4747${path}`, {
          method,
          headers: { host: '127.0.0.1:4747', 'content-type': 'application/json' },
          ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        });
      const pdf = Buffer.from('%PDF-1.7\n%âãÏÓ\n1 0 obj\nendobj\n%%EOF\n', 'latin1');
      const path = `/api/resumes/${docId}/submission-pdf`;
      const payload = { filename: "토스 (지원자's) 이력서.pdf", base64: pdf.toString('base64') };
      assert.equal(store.hasSubmissionPdf(docId), false);
      assert.equal((await req(path)).status, 404);
      assert.equal((await req(path, 'PUT', { ...payload, filename: '../../resume.pdf' })).status, 400);
      assert.equal((await req(path, 'PUT', { ...payload, base64: Buffer.from('<html>').toString('base64') })).status, 400);
      assert.equal((await req(path, 'PUT', { ...payload, base64: ` ${payload.base64}` })).status, 400);
      assert.equal((await req('/api/resumes/missing/submission-pdf', 'PUT', payload)).status, 404);
      assert.equal((await req(path, 'PUT', payload)).status, 204);
      assert.equal(store.hasSubmissionPdf(docId), true);
      const submission = await req(path);
      assert.equal(submission.status, 200);
      assert.equal(submission.headers.get('content-type'), 'application/pdf');
      assert.equal(submission.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(submission.headers.get('cache-control'), 'private, no-store');
      assert.match(submission.headers.get('content-disposition')!, /^attachment;.*%28.*%27/);
      assert.deepEqual(Buffer.from(await submission.arrayBuffer()), pdf);
      const original = await (await req(`/api/resumes/${docId}`)).json();
      assert.equal((await req(`/api/resumes/${docId}`, 'PUT', { title: '수정한 이력서', data: original.data })).status, 200);
      assert.equal(await (await req(`/api/resumes/${docId}/pdf`)).text(), '%PDF-fake');
      assert.deepEqual(Buffer.from(await (await req(path)).arrayBuffer()), pdf);
      assert.equal((await req(path, 'DELETE')).status, 204);
      assert.equal((await req(path)).status, 404);
      assert.equal((await req(path, 'PUT', payload)).status, 204);
      assert.equal((await req(`/api/editor/resumes/${docId}`, 'DELETE')).status, 204);
      assert.equal(store.hasSubmissionPdf(docId), false);
    } finally {
      store.close();
    }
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
    assert.equal(ok.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.match(await ok.text(), /Noto Sans KR/);
    const bad = await req('/fonts/..%2F..%2Fpackage.json');
    assert.equal(bad.status, 404);
  });
});

describe('http: username and password required', () => {
  const username = 'admin';
  const password = 'test-password-0123456789';
  const account = makeAccount(username, password);
  const { app } = setup('0.0.0.0', account);
  const host = '192.168.1.105:4747';
  const req = (path: string, init: RequestInit = {}) =>
    app.request(`http://${host}${path}`, { ...init, headers: { host, ...init.headers }, redirect: 'manual' });

  const login = (user: string, pass: string, headers: Record<string, string> = {}) =>
    req('/login', { method: 'POST', headers, body: new URLSearchParams({ username: user, password: pass }) });

  test('unauthenticated API is 401 and the page redirects to login', async () => {
    assert.equal((await req('/api/resumes')).status, 401);
    const page = await req('/');
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), '/login');
  });

  test('wrong password, wrong username and old bearer authentication are rejected', async () => {
    assert.equal((await login(username, 'wrong')).status, 401);
    assert.equal((await login('wrong', password)).status, 401);
    assert.equal((await req('/api/resumes', { headers: { authorization: `Bearer ${password}` } })).status, 401);
  });

  test('credentials in URL are ignored and form login sets a signed session cookie', async () => {
    const urlLogin = await req(`/login?username=${username}&password=${password}`);
    assert.equal(urlLogin.status, 200);
    assert.equal(urlLogin.headers.get('set-cookie'), null);
    assert.match(await urlLogin.text(), /autocomplete="username"/);
    const res = await login(username, password, { 'x-forwarded-proto': 'https' });
    assert.equal(res.status, 302);
    const cookie = res.headers.get('set-cookie')!;
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Secure/);
    assert.ok(!cookie.includes(password));
    const value = cookie.split(';')[0]!;
    assert.equal((await req('/api/resumes', { headers: { cookie: value } })).status, 200);
    assert.equal((await req('/api/resumes', { headers: { cookie: `${value}x` } })).status, 401);
  });

  test('a new login clears the selected profile cookie', async () => {
    const headers = { cookie: 'dym_profile=previous-profile' };
    const failed = await login(username, 'wrong', headers);
    assert.equal(failed.headers.get('set-cookie'), null);
    const res = await login(username, password, headers);
    assert.equal(res.status, 302);
    const cookies = res.headers.getSetCookie();
    assert.ok(cookies.some((value) => value.startsWith('dym_session=')));
    assert.ok(cookies.some((value) => value.startsWith('dym_session=') && value.includes('Max-Age=2592000')));
    assert.ok(cookies.some((value) => value.startsWith('dym_profile=;') && value.includes('Max-Age=0') && value.includes('Path=/')));
  });

  test('login form with Origin: null is accepted only when the browser says same-origin', async () => {
    assert.equal((await login(username, password, { origin: 'null', 'sec-fetch-site': 'same-origin' })).status, 302);
    assert.equal((await login(username, password, { origin: 'null', 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await login(username, password, { origin: 'null' })).status, 403);
  });

  test('password change persists, replaces the caller session and revokes old sessions', async () => {
    const dataDir = tempDir();
    const passwordFile = join(dataDir, 'auth-password');
    writeFileSync(passwordFile, '1234\n', { mode: 0o600 });
    const initial = resolveConfig({ host: '0.0.0.0', dataDir }, { DYM_USERNAME: 'test-user' });
    const { app: passwordApp } = setup(initial.host, initial.account);
    function signIn(pass: string) {
      return passwordApp.request(`http://${host}/login`, {
        method: 'POST',
        headers: { host },
        body: new URLSearchParams({ username: 'test-user', password: pass }),
      });
    }
    const first = await signIn('1234');
    assert.equal(first.status, 302);
    const previous = first.headers.get('set-cookie')!.split(';')[0]!;
    function restarted() {
      const config = resolveConfig({ host: '0.0.0.0', dataDir }, { DYM_USERNAME: 'test-user' });
      return setup(config.host, config.account).app;
    }
    const status = async (app: typeof passwordApp, cookie: string) => (await app.request(`http://${host}/api/info`, { headers: { host, cookie } })).status;
    assert.equal(await status(restarted(), previous), 200);

    function change(currentPassword: string, newPassword: string, cookie?: string) {
      return passwordApp.request(`http://${host}/api/account/password`, {
        method: 'PUT',
        headers: { host, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
    }
    assert.equal((await change('1234', '5678')).status, 401);
    assert.equal((await change('wrong', '5678', previous)).status, 400);
    assert.equal(readFileSync(passwordFile, 'utf8').trim(), '1234');
    const changed = await change('1234', '5678', previous);
    assert.equal(changed.status, 204);
    const updated = changed.headers.get('set-cookie')!.split(';')[0]!;
    assert.notEqual(previous, updated);
    assert.equal(readFileSync(passwordFile, 'utf8').trim(), '5678');
    if (process.platform !== 'win32') assert.equal(statSync(passwordFile).mode & 0o777, 0o600);
    assert.equal((await passwordApp.request(`http://${host}/api/info`, { headers: { host, cookie: previous } })).status, 401);
    assert.equal((await passwordApp.request(`http://${host}/api/info`, { headers: { host, cookie: updated } })).status, 200);
    const afterRestart = restarted();
    assert.equal(await status(afterRestart, previous), 401);
    assert.equal(await status(afterRestart, updated), 200);
    assert.equal((await change('5678', '1234', updated)).status, 204);
    assert.equal(await status(restarted(), previous), 401);
    assert.equal((await signIn('5678')).status, 401);
    assert.equal((await signIn('1234')).status, 302);
  });

  test('repeated failed login attempts are throttled', async () => {
    const { app: limited } = setup('0.0.0.0', account);
    const attempt = () =>
      limited.request(`http://${host}/login`, {
        method: 'POST',
        headers: { host },
        body: new URLSearchParams({ username, password: 'wrong' }),
      });
    for (let i = 0; i < 8; i++) assert.equal((await attempt()).status, 401);
    const blocked = await attempt();
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  });
});

describe('web index', () => {
  test('index.html is revalidated so a new deploy shows up without a hard refresh', async () => {
    const webDir = tempDir();
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><div id="root"></div>');
    const dataDir = tempDir();
    const store = Store.open(dataDir);
    const app = createApp({ config: { host: '127.0.0.1', account: null, dataDir }, store, pdf: fakePdf, ai: fakeAi, webDir });
    for (const path of ['/', '/anything']) {
      const res = await app.request(`http://127.0.0.1:4747${path}`, { headers: { host: '127.0.0.1:4747' } });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-cache');
    }
  });
});
