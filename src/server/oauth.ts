// 원격 MCP의 OAuth. 인가 서버는 hkaimcp/oauth이고, 여기서는 등용문 승인 화면(어느 프로필을 연결할지)만 만든다.
// 승인하면 그 프로필이 grant의 subject가 된다.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getConnInfo } from '@hono/node-server/conninfo';
import { type ClientMetadataDocumentOptions, createOAuthServer, sqliteStore } from 'hkaimcp/oauth';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { MUSE_REQUEST } from '../shared/integrations.js';
import { escapeHtml } from '../shared/render.js';
import { PROFILE_COOKIE } from './auth.js';
import { isLoopbackHost } from './config.js';

type Profile = { id: string; name: string };

const GRANTS_PER_PROFILE = 25;
const NONCE = /^[A-Za-z0-9_-]{43}$/;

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

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function createMcpOAuth(
  db: DatabaseSync,
  origin: string,
  getProfile: (cookie: string | undefined) => Profile | null,
  clientDocuments?: ClientMetadataDocumentOptions,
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
  const secure = configured.protocol === 'https:';
  const nonceCookie = secure ? '__Host-dym_oauth_approval' : 'dym_oauth_approval';
  const cookieOptions = { path: '/', httpOnly: true, sameSite: 'Strict' as const, secure };

  const oauth = createOAuthServer({
    issuer,
    resource: `${issuer}/mcp`,
    consentUrl: `${issuer}/oauth/consent`,
    scopes: { deungyongmun: '선택한 프로필의 문서, 공고, 지원 기록, 경력 조회와 알림 설정' },
    tokenPrefix: 'dym',
    resourceName: '등용문',
    store: sqliteStore(db),
    // client_id가 HTTPS 주소인 클라이언트(OAuth Client ID Metadata Documents, MCP 2025-11-25)는 등록 없이 그 문서로 확인한다.
    clientIdMetadataDocuments: clientDocuments ?? true,
  });

  const clientAddress = (c: Context) => {
    try {
      return getConnInfo(c).remote.address;
    } catch {
      return undefined;
    }
  };

  /** /.well-known/*, /register, /authorize, /token, /revoke. 로그인 없이 열려 있어야 한다. */
  const publicRoutes: MiddlewareHandler = async (c, next) => {
    const address = clientAddress(c);
    return (await oauth.handle(c.req.raw, address ? { clientAddress: address } : {})) ?? next();
  };

  const consentRoutes = new Hono();
  consentRoutes.use('/oauth/consent', bodyLimit({ maxSize: 8 * 1024 }));

  consentRoutes.get('/oauth/consent', async (c) => {
    c.header('Cache-Control', 'no-store');
    const requestId = c.req.query('request') ?? '';
    const request = await oauth.pending(requestId);
    if (!request) return c.html(page('<p>연결 요청이 만료되었습니다. 클라이언트에서 연결을 다시 시작해 주세요.</p>'), 400);
    const profile = getProfile(getCookie(c, PROFILE_COOKIE));
    if (!profile) {
      const resume = `/oauth/consent?request=${encodeURIComponent(requestId)}`;
      return c.html(page(`<p>먼저 등용문에서 연결할 프로필을 선택하세요.</p><p><a href="/?authorize=${encodeURIComponent(resume)}">프로필 선택</a></p>`));
    }
    if ((await oauth.grants(profile.id)).length >= GRANTS_PER_PROFILE) {
      return c.html(page('<p>연결을 추가하려면 설정에서 기존 OAuth 연결을 해제하세요.</p>'), 409);
    }
    const nonce = randomBytes(32).toString('base64url');
    setCookie(c, nonceCookie, nonce, { ...cookieOptions, maxAge: 600 });
    // form-action은 걸지 않는다: 브라우저가 승인 뒤 클라이언트로 가는 리디렉트에도 적용해 막는다.
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
    const who = request.platform === 'grok' ? 'Grok Bot' : request.platform === 'muse' ? 'Meta Muse' : (request.clientName ?? request.redirectLabel);
    // Muse는 웹훅을 받지 못하고 MCP instructions도 읽지 않는다. 이름만 Muse인 앱에도 안내는 보이되, 제목에는 쓰지 않는다.
    const muse = request.platform === 'muse' || /\bmuse\b/i.test(request.clientName ?? '');
    return c.html(
      page(`
<dl><dt>클라이언트</dt><dd>${escapeHtml(who)}</dd>${request.clientIdHost ? `<dt>앱 정보를 올린 곳</dt><dd>${escapeHtml(request.clientIdHost)}</dd>` : ''}<dt>연결할 프로필</dt><dd>${escapeHtml(profile.name)}</dd><dt>응답을 받을 곳</dt><dd>${escapeHtml(request.redirectLabel)}</dd></dl>
${muse ? `<p>Meta Muse는 알림을 받지 못하고 정해 둔 때마다 확인합니다. 승인한 뒤 Muse에게 이렇게 말하세요: 「${escapeHtml(MUSE_REQUEST)}」</p>` : ''}
${request.redirectKind === 'loopback' ? '<p>이 컴퓨터에서 연결을 시작한 앱인지 확인하세요.</p>' : ''}
<p>이 앱에 문서와 경력 등 선택한 프로필의 MCP 도구 접근을 허용합니다. 설정에서 나중에 해제할 수 있습니다.</p>
<form method="post" action="/oauth/consent">
<input type="hidden" name="request" value="${escapeHtml(request.id)}">
<input type="hidden" name="nonce" value="${nonce}">
<button type="submit" name="decision" value="allow">연결 승인</button>
<button type="submit" name="decision" value="deny">취소</button>
</form>`),
    );
  });

  consentRoutes.post('/oauth/consent', async (c) => {
    const body = await c.req.parseBody();
    const nonce = typeof body.nonce === 'string' ? body.nonce : '';
    const cookie = getCookie(c, nonceCookie) ?? '';
    const requestId = typeof body.request === 'string' ? body.request : '';
    const decision = body.decision;
    const profile = getProfile(getCookie(c, PROFILE_COOKIE));
    const expired = () => c.html(page('<p>승인 요청이 만료되었거나 프로필이 바뀌었습니다. 클라이언트에서 다시 연결해 주세요.</p>'), 400);
    if (!profile || !NONCE.test(nonce) || !NONCE.test(cookie) || !same(nonce, cookie) || (decision !== 'allow' && decision !== 'deny')) {
      return expired();
    }
    deleteCookie(c, nonceCookie, cookieOptions);
    if (decision === 'allow' && (await oauth.grants(profile.id)).length >= GRANTS_PER_PROFILE) {
      return c.html(page('<p>연결을 추가하려면 설정에서 기존 OAuth 연결을 해제하세요.</p>'), 409);
    }
    const destination = decision === 'allow' ? await oauth.approve(requestId, { subject: profile.id }) : await oauth.deny(requestId);
    return destination ? c.redirect(destination, 303) : expired();
  });

  return {
    origin: issuer,
    publicRoutes,
    consentRoutes,
    resourceMetadataUrl: oauth.resourceMetadataUrl,
    /** Bearer 토큰이 이 프로필의 OAuth grant면 { profile_id, id: grant id }. */
    async authenticate(authorization: string | undefined) {
      const access = await oauth.authenticate(authorization);
      return access ? { profile_id: access.subject, id: access.grantId } : undefined;
    },
    async grants(profileId: string) {
      return (await oauth.grants(profileId)).map((grant) => ({
        id: grant.id,
        name: grant.clientName ?? grant.redirectLabel,
        host: grant.redirectLabel,
        createdAt: new Date(grant.createdAt * 1000).toISOString(),
      }));
    },
    revoke: (profileId: string, grantId: string) => oauth.revokeGrant(profileId, grantId),
    purge: () => oauth.purge(),
  };
}

export type McpOAuth = ReturnType<typeof createMcpOAuth>;
