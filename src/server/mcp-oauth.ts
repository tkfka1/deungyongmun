import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { escapeHtml } from '../shared/render.js';
import { PROFILE_COOKIE } from './auth.js';
import { isLoopbackHost } from './config.js';

const SCOPE = 'deungyongmun';
const OFFLINE = 'offline_access';
const ACCESS_SECONDS = 3_600;
const REFRESH_SECONDS = 30 * 86_400;
const CONSENT_SECONDS = 600;
const CODE_SECONDS = 120;
const CLIENT_MS = 30 * 86_400_000;
const GRANTS_PER_PROFILE = 25;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const ACCESS = /^dym_oacc_[A-Za-z0-9_-]{43}$/;
const REFRESH = /^dym_oref_[A-Za-z0-9_-]{43}$/;
const CODE = /^dym_oc_[A-Za-z0-9_-]{43}$/;
const PKCE = /^[A-Za-z0-9._~-]{43,128}$/;

function parseScopes(value: string | null): string | null {
  if (value === null || value === '') return SCOPE;
  const parts = value.trim().split(/ +/);
  if (parts.some((part) => part !== SCOPE && part !== OFFLINE)) return null;
  return parts.includes(OFFLINE) ? SCOPE + ' ' + OFFLINE : SCOPE;
}

function permitsScope(value: string | null, scope: string): boolean {
  if (value === null || value === '') return true;
  const requested = parseScopes(value);
  return !!requested && requested.split(' ').every((x) => scope.split(' ').includes(x));
}

type Profile = { id: string; name: string };
type ClientRow = { id: string; name: string; redirects: string; secret_hash: string | null };
type GrantRow = { id: string; client_id: string; profile_id: string; refresh_until: number; scope: string };
type ApprovalRow = {
  id: string;
  client_id: string;
  profile_id: string;
  audience: string;
  redirect: string;
  state: string | null;
  scope: string;
  challenge: string;
  nonce_hash: string;
};
type CodeRow = Omit<ApprovalRow, 'id' | 'nonce_hash' | 'state'>;

const opaque = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const challengeOf = (value: string) => createHash('sha256').update(value).digest('base64url');
const throttleTime = () => Date.now() - CLIENT_MS;

function same(a: string, b: string): boolean {
  const first = Buffer.from(a);
  const second = Buffer.from(b);
  return first.length === second.length && timingSafeEqual(first, second);
}

function redirectAddress(value: string, issuer: string): URL | null {
  if (value.length > 2000 || /\p{Cc}/u.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash || url.origin === issuer) return null;
    if (url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHost(url.hostname))) return url;
  } catch {
    return null;
  }
  return null;
}

function form(c: Context, keys: string[]): Promise<URLSearchParams | null> {
  if (c.req.header('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded') {
    return Promise.resolve(null);
  }
  return c.req.text().then((text) => {
    const values = new URLSearchParams(text);
    return keys.some((key) => values.getAll(key).length > 1) ? null : values;
  });
}

function page(content: string): string {
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>등용문 MCP 연결 승인</title>
<style>
*{box-sizing:border-box}body{font-family:system-ui,sans-serif;margin:0;background:#13100f;color:#faf6f2;min-height:100vh;display:grid;place-items:center;padding:20px}
main{width:min(100%,440px);background:#201b19;border:1px solid #51453f;border-radius:14px;padding:28px;overflow-wrap:anywhere}h1{margin:0 0 20px;font-size:25px}
p,dt,dd{line-height:1.6}dt{color:#d4b9af}dd{margin:0 0 8px}form{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px}
button,a{font:inherit}a{color:#ffbbac}button{color:#fff;background:#a82d23;border:0;border-radius:7px;min-height:44px;padding:8px 14px;cursor:pointer}
button[name=decision][value=deny]{background:#39302d}:focus-visible{outline:2px solid #ffab92;outline-offset:3px}
</style></head><body><main><h1>MCP 연결 승인</h1>${content}</main></body></html>`;
}

export function createMcpOAuth(
  db: DatabaseSync,
  origin: string,
  getProfile: (cookie: string | undefined) => Profile | null,
  revokeSubscriptions: (profileId: string, keyId: string) => void,
) {
  const configured = new URL(origin);
  if (
    (configured.protocol !== 'https:' && !(configured.protocol === 'http:' && isLoopbackHost(configured.hostname))) ||
    configured.username ||
    configured.password ||
    configured.pathname !== '/' ||
    configured.search ||
    configured.hash
  ) {
    throw new Error('MCP OAuth의 주소는 HTTPS origin이어야 합니다.');
  }
  const issuer = configured.origin;
  const audience = issuer + '/mcp';
  const secure = configured.protocol === 'https:';
  const nonceCookie = secure ? '__Host-dym_oauth_approval' : 'dym_oauth_approval';
  const cookieOptions = { path: '/', httpOnly: true, sameSite: 'Strict' as const, secure };

  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      redirects TEXT NOT NULL,
      secret_hash TEXT,
      last_use INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mcp_oauth_approvals (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      audience TEXT NOT NULL,
      redirect TEXT NOT NULL,
      state TEXT,
      scope TEXT NOT NULL,
      challenge TEXT NOT NULL,
      nonce_hash TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
      hash TEXT PRIMARY KEY,
      client_id TEXT NOT NULL REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      audience TEXT NOT NULL,
      redirect TEXT NOT NULL,
      scope TEXT NOT NULL,
      challenge TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mcp_oauth_grants (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      audience TEXT NOT NULL,
      redirect_host TEXT NOT NULL,
      scope TEXT NOT NULL,
      access_hash TEXT NOT NULL UNIQUE,
      refresh_hash TEXT NOT NULL UNIQUE,
      access_until INTEGER NOT NULL,
      refresh_until INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mcp_oauth_refresh_seen (
      hash TEXT PRIMARY KEY,
      grant_id TEXT NOT NULL REFERENCES mcp_oauth_grants(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
  `);

  const client = (id: string) => db.prepare('SELECT id, name, redirects, secret_hash FROM mcp_oauth_clients WHERE id = ?').get(id) as ClientRow | undefined;

  function trimExpired() {
    const now = Date.now();
    db.prepare('DELETE FROM mcp_oauth_approvals WHERE expires_at <= ?').run(now);
    db.prepare('DELETE FROM mcp_oauth_codes WHERE expires_at <= ?').run(now);
    db.prepare('DELETE FROM mcp_oauth_refresh_seen WHERE expires_at <= ?').run(now);
    const expired = db.prepare('SELECT id, profile_id FROM mcp_oauth_grants WHERE refresh_until <= ?').all(now) as { id: string; profile_id: string }[];
    for (const grant of expired) revoke(grant.profile_id, grant.id);
    db.prepare(`DELETE FROM mcp_oauth_clients WHERE last_use <= ?
      AND NOT EXISTS (SELECT 1 FROM mcp_oauth_grants WHERE client_id = mcp_oauth_clients.id)`).run(throttleTime());
  }

  function mint(scope: string) {
    const access_token = 'dym_oacc_' + opaque();
    const refresh_token = 'dym_oref_' + opaque();
    const now = Date.now();
    return {
      result: { access_token, refresh_token, token_type: 'Bearer', expires_in: ACCESS_SECONDS, scope },
      accessHash: digest(access_token),
      refreshHash: digest(refresh_token),
      accessUntil: now + ACCESS_SECONDS * 1000,
      refreshUntil: now + REFRESH_SECONDS * 1000,
    };
  }

  function transaction<T>(action: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = action();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function revoke(profileId: string, grantId: string): boolean {
    const removed = db.prepare('DELETE FROM mcp_oauth_grants WHERE profile_id = ? AND id = ? AND audience = ?').run(profileId, grantId, audience);
    if (!removed.changes) return false;
    revokeSubscriptions(profileId, grantId);
    return true;
  }

  const publicRoutes = new Hono();
  const consentRoutes = new Hono();
  const publicPaths = [
    '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-authorization-server',
    '/oauth/register',
    '/oauth/token',
    '/oauth/revoke',
  ];
  const oauthRoutes = [...publicPaths.map((path) => ({ routes: publicRoutes, path })), { routes: consentRoutes, path: '/oauth/authorize' }];
  for (const { routes, path } of oauthRoutes) {
    routes.use(path, async (c, next) => {
      const incoming = new URL(c.req.url);
      if (c.req.header('X-Forwarded-Proto') === 'https') incoming.protocol = 'https:';
      if (incoming.origin !== issuer) return c.notFound();
      const requestOrigin = c.req.header('Origin');
      const sameOriginForm = requestOrigin === 'null' && path === '/oauth/authorize' && c.req.header('Sec-Fetch-Site') === 'same-origin';
      if (c.req.method === 'POST' && requestOrigin && requestOrigin !== issuer && !sameOriginForm) {
        return c.json({ error: 'invalid_request' }, 403);
      }
      await next();
      c.header('Cache-Control', 'no-store');
      c.header('Referrer-Policy', 'no-referrer');
      if (!c.res.headers.has('Content-Security-Policy'))
        c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
      c.header('X-Content-Type-Options', 'nosniff');
    });
    routes.use(path, bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: 'invalid_request' }, 413) }));
  }

  const resourceMetadata = (c: Context) =>
    c.json({
      resource: audience,
      authorization_servers: [issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: [SCOPE, OFFLINE],
      resource_name: '등용문',
    });
  publicRoutes.get('/.well-known/oauth-protected-resource/mcp', resourceMetadata);
  publicRoutes.get('/.well-known/oauth-protected-resource', resourceMetadata);
  publicRoutes.get('/.well-known/oauth-authorization-server', (c) =>
    c.json({
      issuer,
      authorization_endpoint: issuer + '/oauth/authorize',
      registration_endpoint: issuer + '/oauth/register',
      token_endpoint: issuer + '/oauth/token',
      revocation_endpoint: issuer + '/oauth/revoke',
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
      revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
      scopes_supported: [SCOPE, OFFLINE],
    }),
  );

  publicRoutes.post('/oauth/register', async (c) => {
    if (c.req.header('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      return c.json({ error: 'invalid_request' }, 415);
    }
    const body = await c.req.json().catch(() => null);
    const method = body?.token_endpoint_auth_method ?? 'none';
    if (!body || !['none', 'client_secret_post'].includes(method)) return c.json({ error: 'invalid_client_metadata' }, 400);
    const redirects: unknown = body.redirect_uris;
    if (
      !Array.isArray(redirects) ||
      redirects.length < 1 ||
      redirects.length > 5 ||
      redirects.some((value) => typeof value !== 'string' || !redirectAddress(value, issuer))
    ) {
      return c.json({ error: 'invalid_redirect_uri' }, 400);
    }
    if (
      (body.response_types !== undefined && (!Array.isArray(body.response_types) || body.response_types.length !== 1 || body.response_types[0] !== 'code')) ||
      (body.grant_types !== undefined &&
        (!Array.isArray(body.grant_types) ||
          !body.grant_types.includes('authorization_code') ||
          body.grant_types.some((grant: unknown) => grant !== 'authorization_code' && grant !== 'refresh_token')))
    ) {
      return c.json({ error: 'invalid_client_metadata' }, 400);
    }
    trimExpired();
    const count = db.prepare('SELECT COUNT(*) AS n FROM mcp_oauth_clients').get() as { n: number };
    if (count.n >= 500) return c.json({ error: 'temporarily_unavailable' }, 503);
    const name =
      typeof body.client_name === 'string'
        ? body.client_name
            .trim()
            .slice(0, 80)
            .replace(/\p{Cc}/gu, '')
        : '';
    const clientId = 'dym_app_' + opaque();
    const secret = method === 'client_secret_post' ? opaque() : null;
    db.prepare('INSERT INTO mcp_oauth_clients VALUES (?, ?, ?, ?, ?)').run(
      clientId,
      name || 'MCP 클라이언트',
      JSON.stringify(redirects),
      secret && digest(secret),
      Date.now(),
    );
    return c.json(
      {
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: name || 'MCP 클라이언트',
        redirect_uris: redirects,
        token_endpoint_auth_method: method,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      },
      201,
    );
  });

  consentRoutes.get('/oauth/authorize', (c) => {
    const params = new URL(c.req.url).searchParams;
    const bad = () => c.html(page('<p>유효한 연결 요청을 확인하지 못했습니다. 클라이언트에서 연결을 다시 시작해 주세요.</p>'), 400);
    if (
      ['client_id', 'redirect_uri', 'state', 'scope', 'resource', 'response_type', 'code_challenge', 'code_challenge_method'].some(
        (key) => params.getAll(key).length > 1,
      )
    ) {
      return bad();
    }
    trimExpired();
    const registered = client(params.get('client_id') ?? '');
    const redirect = params.get('redirect_uri') ?? '';
    const state = params.get('state');
    const challenge = params.get('code_challenge') ?? '';
    const scope = parseScopes(params.get('scope'));
    if (
      !registered ||
      !redirectAddress(redirect, issuer) ||
      !(JSON.parse(registered.redirects) as string[]).includes(redirect) ||
      params.get('response_type') !== 'code' ||
      !scope ||
      (params.has('resource') && params.get('resource') !== audience) ||
      params.get('code_challenge_method') !== 'S256' ||
      !TOKEN.test(challenge) ||
      (state?.length ?? 0) > 1000
    ) {
      return bad();
    }

    const profile = getProfile(getCookie(c, PROFILE_COOKIE));
    if (!profile) {
      const resume = '/oauth/authorize?' + params.toString();
      return c.html(page(`<p>먼저 등용문에서 연결할 프로필을 선택하세요.</p><p><a href="/?authorize=${encodeURIComponent(resume)}">프로필 선택</a></p>`));
    }

    const count = db.prepare('SELECT COUNT(*) AS n FROM mcp_oauth_approvals WHERE profile_id = ?').get(profile.id) as { n: number };
    if (count.n >= 20) return c.html(page('<p>대기 중인 승인 요청이 너무 많습니다. 잠시 뒤 다시 시도해 주세요.</p>'), 429);
    const id = randomUUID();
    const nonce = opaque();
    db.prepare('INSERT INTO mcp_oauth_approvals VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      id,
      registered.id,
      profile.id,
      audience,
      redirect,
      state,
      scope,
      challenge,
      digest(nonce),
      Date.now() + CONSENT_SECONDS * 1000,
    );
    setCookie(c, nonceCookie, nonce, { ...cookieOptions, maxAge: CONSENT_SECONDS });
    const redirectUrl = new URL(redirect);
    // Some browsers apply form-action to redirects following the form POST.
    c.header(
      'Content-Security-Policy',
      `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${redirectUrl.origin}; frame-ancestors 'none'; base-uri 'none'`,
    );
    return c.html(
      page(`
<dl><dt>클라이언트</dt><dd>${escapeHtml(registered.name)}</dd><dt>연결할 프로필</dt><dd>${escapeHtml(profile.name)}</dd><dt>응답을 받을 주소</dt><dd>${escapeHtml(redirectUrl.host)}</dd></dl>
${isLoopbackHost(redirectUrl.hostname) ? '<p>이 컴퓨터에서 연결을 시작한 앱인지 확인하세요.</p>' : ''}
<p>이 앱에 문서와 경력 등 선택한 프로필의 MCP 도구 접근을 허용합니다. 설정에서 나중에 해제할 수 있습니다.</p>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="request" value="${id}">
<input type="hidden" name="nonce" value="${nonce}">
<button type="submit" name="decision" value="allow">연결 승인</button>
<button type="submit" name="decision" value="deny">취소</button>
</form>`),
    );
  });

  consentRoutes.post('/oauth/authorize', async (c) => {
    const body = await form(c, ['request', 'nonce', 'decision']);
    const profile = getProfile(getCookie(c, PROFILE_COOKIE));
    const nonce = body?.get('nonce') ?? '';
    const cookie = getCookie(c, nonceCookie) ?? '';
    const decision = body?.get('decision');
    const requestId = body?.get('request') ?? '';
    const request = db.prepare('SELECT * FROM mcp_oauth_approvals WHERE id = ? AND expires_at > ? AND audience = ?').get(requestId, Date.now(), audience) as
      | ApprovalRow
      | undefined;
    if (
      !profile ||
      !request ||
      request.profile_id !== profile.id ||
      !TOKEN.test(nonce) ||
      !TOKEN.test(cookie) ||
      !same(nonce, cookie) ||
      !same(digest(nonce), request.nonce_hash) ||
      (decision !== 'allow' && decision !== 'deny')
    ) {
      return c.html(page('<p>승인 요청이 만료되었거나 프로필이 바뀌었습니다. 클라이언트에서 다시 연결해 주세요.</p>'), 400);
    }
    if (decision === 'allow') {
      const grants = db.prepare('SELECT COUNT(*) AS n FROM mcp_oauth_grants WHERE profile_id = ? AND refresh_until > ?').get(profile.id, Date.now()) as {
        n: number;
      };
      if (grants.n >= GRANTS_PER_PROFILE) return c.html(page('<p>연결을 추가하려면 설정에서 기존 OAuth 연결을 해제하세요.</p>'), 409);
    }

    const code = 'dym_oc_' + opaque();
    transaction(() => {
      db.prepare('DELETE FROM mcp_oauth_approvals WHERE id = ?').run(request.id);
      if (decision === 'allow') {
        db.prepare('INSERT INTO mcp_oauth_codes VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
          digest(code),
          request.client_id,
          request.profile_id,
          audience,
          request.redirect,
          request.scope,
          request.challenge,
          Date.now() + CODE_SECONDS * 1000,
        );
        db.prepare('UPDATE mcp_oauth_clients SET last_use = ? WHERE id = ?').run(Date.now(), request.client_id);
      }
    });
    deleteCookie(c, nonceCookie, cookieOptions);
    const destination = new URL(request.redirect);
    if (request.state !== null) destination.searchParams.set('state', request.state);
    if (decision === 'allow') destination.searchParams.set('code', code);
    else destination.searchParams.set('error', 'access_denied');
    return c.redirect(destination.href, 303);
  });

  function authorizedClient(body: URLSearchParams): ClientRow | null {
    const registered = client(body.get('client_id') ?? '');
    if (!registered) return null;
    const secret = body.get('client_secret');
    if (registered.secret_hash ? !secret || !same(digest(secret), registered.secret_hash) : !!secret) return null;
    return registered;
  }

  publicRoutes.post('/oauth/token', async (c) => {
    const body = await form(c, ['client_id', 'client_secret', 'grant_type', 'code', 'redirect_uri', 'code_verifier', 'refresh_token', 'scope', 'resource']);
    if (!body) return c.json({ error: 'invalid_request' }, 400);
    if (body.has('resource') && body.get('resource') !== audience) return c.json({ error: 'invalid_target' }, 400);
    if (!parseScopes(body.get('scope'))) return c.json({ error: 'invalid_scope' }, 400);
    trimExpired();
    const registered = authorizedClient(body);
    if (!registered) return c.json({ error: 'invalid_client' }, 400);
    const invalidGrant = () => c.json({ error: 'invalid_grant' }, 400);

    if (body.get('grant_type') === 'authorization_code') {
      const code = body.get('code') ?? '';
      const verifier = body.get('code_verifier') ?? '';
      if (!CODE.test(code) || !PKCE.test(verifier)) return invalidGrant();
      const codeHash = digest(code);
      const request = db
        .prepare('SELECT * FROM mcp_oauth_codes WHERE hash = ? AND client_id = ? AND audience = ? AND expires_at > ?')
        .get(codeHash, registered.id, audience, Date.now()) as CodeRow | undefined;
      if (!request || body.get('redirect_uri') !== request.redirect || !same(challengeOf(verifier), request.challenge)) return invalidGrant();
      const count = db.prepare('SELECT COUNT(*) AS n FROM mcp_oauth_grants WHERE profile_id = ? AND refresh_until > ?').get(request.profile_id, Date.now()) as {
        n: number;
      };
      if (count.n >= GRANTS_PER_PROFILE) return c.json({ error: 'temporarily_unavailable' }, 503);
      if (!permitsScope(body.get('scope'), request.scope)) return c.json({ error: 'invalid_scope' }, 400);
      const tokens = mint(request.scope);
      transaction(() => {
        db.prepare('DELETE FROM mcp_oauth_codes WHERE hash = ?').run(codeHash);
        db.prepare('INSERT INTO mcp_oauth_grants VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
          'oauth_' + randomUUID(),
          registered.id,
          request.profile_id,
          audience,
          new URL(request.redirect).host,
          request.scope,
          tokens.accessHash,
          tokens.refreshHash,
          tokens.accessUntil,
          tokens.refreshUntil,
          new Date().toISOString(),
        );
        db.prepare('UPDATE mcp_oauth_clients SET last_use = ? WHERE id = ?').run(Date.now(), registered.id);
      });
      return c.json(tokens.result);
    }
    if (body.get('grant_type') === 'refresh_token') {
      const refresh = body.get('refresh_token') ?? '';
      if (!REFRESH.test(refresh)) return invalidGrant();
      const refreshHash = digest(refresh);
      const grant = db
        .prepare(
          'SELECT id, client_id, profile_id, refresh_until, scope FROM mcp_oauth_grants WHERE refresh_hash = ? AND client_id = ? AND audience = ? AND refresh_until > ?',
        )
        .get(refreshHash, registered.id, audience, Date.now()) as GrantRow | undefined;
      if (!grant) {
        const replay = db
          .prepare(`SELECT grant.id, grant.profile_id FROM mcp_oauth_refresh_seen seen
          JOIN mcp_oauth_grants grant ON grant.id = seen.grant_id
          WHERE seen.hash = ? AND grant.client_id = ? AND grant.audience = ? AND seen.expires_at > ?`)
          .get(refreshHash, registered.id, audience, Date.now()) as { id: string; profile_id: string } | undefined;
        if (replay) revoke(replay.profile_id, replay.id);
        return invalidGrant();
      }
      if (!permitsScope(body.get('scope'), grant.scope)) return c.json({ error: 'invalid_scope' }, 400);
      const tokens = mint(grant.scope);
      transaction(() => {
        db.prepare('INSERT INTO mcp_oauth_refresh_seen VALUES (?, ?, ?)').run(refreshHash, grant.id, grant.refresh_until);
        db.prepare('UPDATE mcp_oauth_grants SET access_hash = ?, refresh_hash = ?, access_until = ?, refresh_until = ? WHERE id = ?').run(
          tokens.accessHash,
          tokens.refreshHash,
          tokens.accessUntil,
          tokens.refreshUntil,
          grant.id,
        );
        db.prepare('UPDATE mcp_oauth_clients SET last_use = ? WHERE id = ?').run(Date.now(), registered.id);
      });
      return c.json(tokens.result);
    }
    return c.json({ error: 'unsupported_grant_type' }, 400);
  });

  publicRoutes.post('/oauth/revoke', async (c) => {
    const body = await form(c, ['client_id', 'client_secret', 'token', 'token_type_hint']);
    if (!body) return c.json({ error: 'invalid_request' }, 400);
    const registered = authorizedClient(body);
    if (!registered) return c.json({ error: 'invalid_client' }, 400);
    const token = body.get('token') ?? '';
    if (ACCESS.test(token) || REFRESH.test(token)) {
      const hash = digest(token);
      const grant = db
        .prepare('SELECT id, profile_id FROM mcp_oauth_grants WHERE (access_hash = ? OR refresh_hash = ?) AND client_id = ? AND audience = ?')
        .get(hash, hash, registered.id, audience) as { id: string; profile_id: string } | undefined;
      if (grant) revoke(grant.profile_id, grant.id);
    }
    return c.body(null, 200);
  });

  return {
    publicRoutes,
    consentRoutes,
    authenticate(token: string) {
      if (!ACCESS.test(token)) return undefined;
      return db
        .prepare('SELECT id, profile_id FROM mcp_oauth_grants WHERE access_hash = ? AND audience = ? AND access_until > ?')
        .get(digest(token), audience, Date.now()) as { id: string; profile_id: string } | undefined;
    },
    grants(profileId: string) {
      return db
        .prepare(`SELECT grant.id, client.name, grant.redirect_host AS host, grant.created_at AS createdAt
        FROM mcp_oauth_grants grant JOIN mcp_oauth_clients client ON client.id = grant.client_id
        WHERE grant.profile_id = ? AND grant.audience = ? AND grant.refresh_until > ?
        ORDER BY grant.created_at DESC`)
        .all(profileId, audience, Date.now()) as { id: string; name: string; host: string; createdAt: string }[];
    },
    revoke,
  };
}
