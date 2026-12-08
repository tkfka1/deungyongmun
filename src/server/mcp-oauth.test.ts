import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Hono } from 'hono';
import { createMcpOAuth } from './mcp-oauth.js';

const issuer = 'http://localhost:4547';
const callback = 'http://127.0.0.1:8999/callback';
const verifier = 'a'.repeat(43);
const challenge = createHash('sha256').update(verifier).digest('base64url');

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE profiles(id TEXT PRIMARY KEY); INSERT INTO profiles VALUES ('one'), ('two');");
  const revoked: [string, string][] = [];
  const oauth = createMcpOAuth(
    db,
    issuer,
    (cookie) => (cookie === 'one' || cookie === 'two' ? { id: cookie, name: '프로필 ' + cookie } : null),
    (profileId, grantId) => revoked.push([profileId, grantId]),
  );
  const app = new Hono();
  app.route('/', oauth.publicRoutes);
  app.route('/', oauth.consentRoutes);
  app.get('/health', (c) => c.text('ok'));
  const raw = (path: string, init?: RequestInit) => app.request(issuer + path, init);
  const post = (path: string, body: Record<string, string>, cookie = '') =>
    raw(path, {
      method: 'POST',
      body: new URLSearchParams(body),
      ...(cookie ? { headers: { Cookie: cookie } } : {}),
    });

  async function register(extra = {}) {
    const response = await raw('/oauth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: '테스트 연결', redirect_uris: [callback], ...extra }),
    });
    assert.equal(response.status, 201);
    return (await response.json()) as { client_id: string; client_secret?: string };
  }
  function path(clientId: string, extras = {}) {
    return (
      '/oauth/authorize?' +
      new URLSearchParams({
        client_id: clientId,
        redirect_uri: callback,
        response_type: 'code',
        resource: issuer + '/mcp',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'test-state',
        scope: 'deungyongmun offline_access',
        ...extras,
      })
    );
  }
  async function open(clientId: string) {
    const page = await raw(path(clientId), { headers: { Cookie: 'dym_profile=one' } });
    assert.equal(page.status, 200);
    const text = await page.text();
    assert.match(text, /테스트 연결/);
    assert.match(text, /프로필 one/);
    assert.match(text, /127\.0\.0\.1:8999/);
    const request = /name="request" value="([^"]+)"/.exec(text)?.[1];
    const nonce = /name="nonce" value="([^"]+)"/.exec(text)?.[1];
    const cookie = page.headers.get('set-cookie')?.split(';', 1)[0];
    assert.ok(request && nonce && cookie);
    return { request, nonce, cookie };
  }
  async function approve(clientId: string) {
    const pending = await open(clientId);
    const response = await post(
      '/oauth/authorize',
      { decision: 'allow', request: pending.request, nonce: pending.nonce },
      pending.cookie + '; dym_profile=one',
    );
    assert.equal(response.status, 303);
    const location = new URL(response.headers.get('location') ?? '');
    assert.equal(location.origin + location.pathname, callback);
    assert.equal(location.searchParams.get('state'), 'test-state');
    const code = location.searchParams.get('code');
    assert.ok(code);
    return code;
  }
  const exchange = (clientId: string, code: string, extras = {}) =>
    post('/oauth/token', {
      client_id: clientId,
      grant_type: 'authorization_code',
      redirect_uri: callback,
      code_verifier: verifier,
      resource: issuer + '/mcp',
      code,
      ...extras,
    });
  return { db, revoked, oauth, raw, app, post, register, path, open, approve, exchange };
}

test('OAuth discovery, profile handoff, PKCE and token rotation stay scoped to the selected profile', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const metadata = await (await f.raw('/.well-known/oauth-authorization-server')).json();
  assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);
  const protectedResource = await (await f.raw('/.well-known/oauth-protected-resource/mcp')).json();
  assert.equal(protectedResource.resource, issuer + '/mcp');
  assert.equal((await f.app.request('http://other.local/health')).status, 200);
  assert.equal((await f.app.request('http://other.local/.well-known/oauth-authorization-server')).status, 404);
  const { client_id } = await f.register();
  const missing = await f.raw(f.path(client_id));
  assert.equal(missing.status, 200);
  assert.match(await missing.text(), /href="\/\?authorize=%2Foauth%2Fauthorize/);

  const code = await f.approve(client_id);
  assert.equal((await f.exchange(client_id, code, { code_verifier: 'b'.repeat(43) })).status, 400);
  assert.equal((await f.exchange(client_id, code, { resource: 'https://other.example/mcp' })).status, 400);
  const exchange = await f.exchange(client_id, code);
  assert.equal(exchange.status, 200);
  const tokens = await exchange.json();
  assert.equal(tokens.scope, 'deungyongmun offline_access');
  const grants = f.oauth.grants('one');
  assert.equal(grants.length, 1);
  assert.equal(grants[0]?.host, '127.0.0.1:8999');
  assert.deepEqual(f.oauth.grants('two'), []);
  assert.deepEqual({ ...f.oauth.authenticate(tokens.access_token) }, { id: grants[0]?.id, profile_id: 'one' });
  assert.equal(f.oauth.revoke('two', grants[0]!.id), false);
  assert.equal((await f.exchange(client_id, code)).status, 400);

  const rotated = await f.post('/oauth/token', { client_id, grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
  assert.equal(rotated.status, 200);
  const second = await rotated.json();
  assert.equal(f.oauth.authenticate(tokens.access_token), undefined);
  assert.ok(f.oauth.authenticate(second.access_token));
  const replay = await f.post('/oauth/token', { client_id, grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
  assert.equal(replay.status, 400);
  assert.equal(f.oauth.authenticate(second.access_token), undefined);
  assert.deepEqual(f.revoked, [['one', grants[0]!.id]]);
});

test('OAuth approval rejects unregistered redirects, missing nonce cookie, cross-profile approval and confidential token exchange without secret', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const creds = await f.register({ token_endpoint_auth_method: 'client_secret_post' });
  assert.ok(creds.client_secret);
  const invalid = await f.raw(f.path(creds.client_id, { redirect_uri: 'https://attacker.invalid/callback' }), { headers: { Cookie: 'dym_profile=one' } });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get('location'), null);
  const pending = await f.open(creds.client_id);
  const body = { decision: 'allow', request: pending.request, nonce: pending.nonce };
  assert.equal((await f.post('/oauth/authorize', body, 'dym_profile=one')).status, 400);
  assert.equal((await f.post('/oauth/authorize', body, pending.cookie + '; dym_profile=two')).status, 400);
  const approve = (site: string) =>
    f.raw('/oauth/authorize', {
      method: 'POST',
      body: new URLSearchParams(body),
      headers: { Cookie: pending.cookie + '; dym_profile=one', Origin: 'null', 'Sec-Fetch-Site': site },
    });
  assert.equal((await approve('cross-site')).status, 403);
  const approved = await approve('same-origin');
  assert.equal(approved.status, 303);
  assert.equal((await f.post('/oauth/authorize', body, pending.cookie + '; dym_profile=one')).status, 400);
  const code = new URL(approved.headers.get('location') ?? '').searchParams.get('code') ?? '';
  assert.equal((await f.exchange(creds.client_id, code)).status, 400);
  const exchange = await f.exchange(creds.client_id, code, { client_secret: creds.client_secret });
  assert.equal(exchange.status, 200);
  const tokens = await exchange.json();
  assert.ok(f.oauth.authenticate(tokens.access_token));
  assert.equal(
    (
      await f.post('/oauth/revoke', {
        client_id: creds.client_id,
        client_secret: creds.client_secret,
        token: tokens.refresh_token,
      })
    ).status,
    200,
  );
  assert.equal(f.oauth.authenticate(tokens.access_token), undefined);
  assert.deepEqual(f.oauth.grants('one'), []);
});
