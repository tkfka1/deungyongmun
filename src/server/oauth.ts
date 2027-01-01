// 원격 MCP의 OAuth. 인가 서버는 hkaimcp/oauth이고, 여기서는 등용문 승인 화면(어느 프로필을 연결할지)만 만든다.
// 승인하면 그 프로필이 grant의 subject가 된다.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getConnInfo } from '@hono/node-server/conninfo';
import { type ClientMetadataDocumentOptions, createOAuthServer, sqliteStore } from 'hkaimcp/oauth';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { MUSE_REQUEST } from '../shared/integrations.js';
import { escapeHtml } from '../shared/render.js';
import { PROFILE_COOKIE, SESSION_COOKIE } from './auth.js';
import { isLoopbackHost } from './config.js';

type Profile = { id: string; name: string; enrollment?: 'new' | 'copy' };

class InvalidEnrollment extends Error {}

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
.profile-id{display:block;color:#d4b9af}
button,a{font:inherit}a{color:#ffbbac}button{color:#fff;background:#a82d23;border:0;border-radius:7px;min-height:44px;padding:8px 14px;cursor:pointer}
label{display:flex;align-items:flex-start;gap:10px;line-height:1.6;cursor:pointer;margin-bottom:10px}input[type=checkbox]{width:20px;height:20px;flex:none;margin:2px 0;accent-color:#a82d23}
button[name=decision][value=deny]{background:#39302d}:focus-visible{outline:2px solid #ffab92;outline-offset:3px}
</style></head><body><main><h1>MCP 연결 승인</h1>${content}</main></body></html>`;
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function createMcpOAuth(
  db: DatabaseSync,
  origin: string,
  getProfile: (cookie: string | undefined, c: Context) => Profile | null,
  enroll: (id: string, saveGrant: () => void) => boolean,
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
  // 다른 요청이나 다른 탭에서 바뀐 프로필로 이전 승인 폼을 제출할 수 없게 한다.
  const consentSecret = randomBytes(32);
  const bindConsent = (c: Context, nonce: string, request: string, profile: string) =>
    createHmac('sha256', consentSecret)
      .update(JSON.stringify([nonce, request, profile, getCookie(c, SESSION_COOKIE)]))
      .digest('base64url');

  const store = sqliteStore(db);
  const oauth = createOAuthServer({
    issuer,
    resource: `${issuer}/mcp`,
    consentUrl: `${issuer}/oauth/consent`,
    scopes: {
      read: '선택한 프로필의 문서, 공고, 지원 기록, 모의면접 문답과 평가, 경력 및 알림 조회',
      write: '공고·분석·문서·포트폴리오 추가 및 수정, 모의면접 결과 저장, 메모 조회 및 편집, 웹훅 관리',
      deungyongmun: '선택한 프로필 조회 (이전 버전)',
    },
    defaultScopes: ['read', 'write'],
    tokenPrefix: 'dym',
    resourceName: '등용문',
    store: {
      ...store,
      saveGrant(grant) {
        if (!grant.extra?.enrollment) return store.saveGrant(grant);
        // hkaimcp가 클라이언트, 승인 코드, PKCE를 검증한 후에만 실행된다.
        // sqliteStore는 동기로 쓰므로 프로필과 최초 연결을 같은 트랜잭션에서 확정한다.
        if (
          grant.extra.platform !== 'muse' ||
          !enroll(grant.subject, () => {
            if (store.saveGrant(grant) !== undefined) throw new Error('동기식 OAuth 저장소가 필요합니다.');
          })
        )
          throw new InvalidEnrollment();
      },
    },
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
    try {
      return (await oauth.handle(c.req.raw, address ? { clientAddress: address } : {})) ?? next();
    } catch (err) {
      if (!(err instanceof InvalidEnrollment)) throw err;
      c.header('Cache-Control', 'no-store');
      c.header('Pragma', 'no-cache');
      return c.json({ error: 'invalid_grant', error_description: 'Profile setup expired or was cancelled.' }, 400);
    }
  };

  const consentRoutes = new Hono();
  consentRoutes.use('/oauth/consent', bodyLimit({ maxSize: 8 * 1024 }));

  consentRoutes.get('/oauth/consent', async (c) => {
    c.header('Cache-Control', 'no-store');
    const requestId = c.req.query('request') ?? '';
    const request = await oauth.pending(requestId);
    if (!request) return c.html(page('<p>연결 요청이 만료되었습니다. 클라이언트에서 연결을 다시 시작해 주세요.</p>'), 400);
    if (!request.scopes.some(({ name }) => name === 'read' || name === 'deungyongmun')) {
      return c.html(page('<p>조회 권한이 필요합니다. 클라이언트에서 read 범위를 포함해 다시 요청하세요.</p>'), 400);
    }
    const profile = getProfile(getCookie(c, PROFILE_COOKIE), c);
    if (!profile) {
      const resume = `/oauth/consent?request=${encodeURIComponent(requestId)}`;
      return c.html(page(`<p>먼저 등용문에서 연결할 프로필을 선택하세요.</p><p><a href="/?authorize=${encodeURIComponent(resume)}">프로필 선택</a></p>`));
    }
    if (profile.enrollment && request.platform !== 'muse') {
      return c.html(page('<p>새 프로필은 Muse에서 연결해 주세요.</p>'), 403);
    }
    if ((await oauth.grants(profile.id)).length >= GRANTS_PER_PROFILE) {
      return c.html(page('<p>연결을 추가하려면 설정에서 기존 OAuth 연결을 해제하세요.</p>'), 409);
    }
    const nonce = randomBytes(32).toString('base64url');
    setCookie(c, nonceCookie, bindConsent(c, nonce, request.id, profile.id), { ...cookieOptions, maxAge: 600 });
    // form-action은 걸지 않는다: 브라우저가 승인 뒤 클라이언트로 가는 리디렉트에도 적용해 막는다.
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
    const muse = request.platform === 'muse';
    const who = request.platform === 'grok' ? 'Grok Bot' : muse ? 'Meta Muse' : (request.clientName ?? request.redirectLabel);
    return c.html(
      page(`
<dl><dt>클라이언트</dt><dd>${escapeHtml(who)}</dd>${request.clientIdHost ? `<dt>앱 정보를 올린 곳</dt><dd>${escapeHtml(request.clientIdHost)}</dd>` : ''}
<dt>연결할 프로필</dt><dd>${escapeHtml(profile.name)}<small class="profile-id">프로필 ID ${escapeHtml(profile.id)}</small></dd>
<dt>응답을 받을 곳</dt><dd>${escapeHtml(request.redirectLabel)}</dd></dl>
${profile.enrollment === 'copy' ? '<p>연결이 끝나면 복사본이 생성됩니다. Muse는 복사한 이력서와 경력, 공고, 지원 기록, 완료된 모의면접을 읽을 수 있습니다.</p>' : profile.enrollment ? '<p>연결이 끝나면 이 이름으로 새 프로필을 만듭니다.</p>' : ''}
${muse && !profile.enrollment ? `<p>Meta Muse는 알림을 받지 못하고 정해 둔 때마다 확인합니다. 승인한 뒤 Muse에게 이렇게 말하세요: 「${escapeHtml(MUSE_REQUEST)}」</p>` : ''}
${request.redirectKind === 'loopback' ? '<p>이 컴퓨터에서 연결을 시작한 앱인지 확인하세요.</p>' : ''}
<p>이 앱이 선택한 프로필의 이력서, 경력, 공고, 지원 기록, 모의면접 문답과 평가, 알림을 읽을 수 있습니다. 설정에서 언제든 연결을 해제할 수 있습니다.</p>
<form method="post" action="/oauth/consent">
<input type="hidden" name="request" value="${escapeHtml(request.id)}">
<input type="hidden" name="nonce" value="${nonce}">
${request.scopes.some(({ name }) => name === 'write') ? '<label><input type="checkbox" name="write" value="1">공고·분석·문서·포트폴리오 추가 및 수정, 모의면접 결과 저장, 메모 조회 및 편집, 웹훅 관리 허용</label>' : ''}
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
    const profile = getProfile(getCookie(c, PROFILE_COOKIE), c);
    const expired = () => c.html(page('<p>승인 요청이 만료되었거나 프로필이 바뀌었습니다. 클라이언트에서 다시 연결해 주세요.</p>'), 400);
    if (
      !profile ||
      !NONCE.test(nonce) ||
      !NONCE.test(cookie) ||
      !same(bindConsent(c, nonce, requestId, profile.id), cookie) ||
      (decision !== 'allow' && decision !== 'deny')
    ) {
      return expired();
    }
    const request = await oauth.pending(requestId);
    if (!request || (profile.enrollment && request.platform !== 'muse')) return expired();
    const requested = request.scopes.map(({ name }) => name);
    const scopes: string[] = requested.filter((name) => name === 'read' || name === 'deungyongmun');
    if (decision === 'allow' && !scopes.length) return expired();
    if (decision === 'allow' && body.write !== undefined) {
      if (body.write !== '1' || !requested.includes('write')) return expired();
      scopes.push('write');
    }
    deleteCookie(c, nonceCookie, cookieOptions);
    if (decision === 'allow' && (await oauth.grants(profile.id)).length >= GRANTS_PER_PROFILE) {
      return c.html(page('<p>연결을 추가하려면 설정에서 기존 OAuth 연결을 해제하세요.</p>'), 409);
    }
    // 연결 표시에는 OAuth 서버가 판별한 플랫폼만 쓴다. 읽기·쓰기 권한은 승인한 범위로만 정한다.
    const extra = request.platform === 'muse' ? { platform: request.platform, ...(profile.enrollment && { enrollment: true }) } : undefined;
    const destination = decision === 'allow' ? await oauth.approve(requestId, { subject: profile.id, scopes, extra }) : await oauth.deny(requestId);
    return destination ? c.redirect(destination, 303) : expired();
  });

  return {
    origin: issuer,
    publicRoutes,
    consentRoutes,
    resourceMetadataUrl: oauth.resourceMetadataUrl,
    /** 예전 deungyongmun 범위로 승인한 연결은 조회 권한만 가진다. */
    async authenticate(authorization: string | undefined) {
      const access = await oauth.authenticate(authorization);
      return access ? { profile_id: access.subject, id: access.grantId, write: access.scopes.includes('write') } : undefined;
    },
    async grants(profileId: string) {
      return (await oauth.grants(profileId)).map((grant) => ({
        id: grant.id,
        name: grant.clientName ?? grant.redirectLabel,
        host: grant.redirectLabel,
        ...(grant.extra?.platform === 'muse' && { muse: true as const }),
        write: grant.scopes.includes('write'),
        createdAt: new Date(grant.createdAt * 1000).toISOString(),
      }));
    },
    revoke: (profileId: string, grantId: string) => oauth.revokeGrant(profileId, grantId),
    purge: () => oauth.purge(),
  };
}

export type McpOAuth = ReturnType<typeof createMcpOAuth>;
