// 원격 MCP의 OAuth. 인가 서버는 hkaimcp/oauth이고, 여기서는 등용문 승인 화면(어느 프로필을 연결할지)만 만든다.
// 승인하면 그 프로필이 grant의 subject가 된다.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getConnInfo } from '@hono/node-server/conninfo';
import { type ClientMetadataDocumentOptions, type PendingView, sqliteStore } from 'hkaimcp/oauth';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { MUSE_REQUEST } from '../shared/integrations.js';
import { escapeHtml } from '../shared/render.js';
import { SESSION_COOKIE } from './auth.js';
import { isLoopbackHost } from './config.js';
import { mcpResources } from './mcpResources.js';

type Profile = { id: string; name: string; enrollment?: 'new' | 'copy'; locked?: boolean };

type WaitingProfile = Profile & { enrollment: 'new' | 'copy'; locked: boolean };

interface ConsentProfiles {
  path(id: string): string;
  existing(): Profile[];
  current(c: Context): Profile | null;
  waiting(): WaitingProfile[];
  unlock(id: string, pin: unknown): { ok: true } | { ok: false; error: string };
  complete(id: string, saveGrant: () => void): boolean;
}

class InvalidEnrollment extends Error {}

const pinField =
  '<label class="pin">프로필 PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" required></label>';
const GRANTS_PER_PROFILE = 25;
const NONCE = /^[A-Za-z0-9_-]{43}$/;

function page(content: string, heading = 'MCP 연결 승인'): string {
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>등용문 MCP 연결 승인</title>
<style>
*{box-sizing:border-box}body{font-family:system-ui,sans-serif;margin:0;background:#13100f;color:#faf6f2;min-height:100vh;display:grid;place-items:center;padding:20px}
main{width:min(100%,440px);background:#201b19;border:1px solid #51453f;border-radius:14px;padding:28px;overflow-wrap:anywhere}h1{margin:0 0 20px;font-size:25px}
p,dt,dd{line-height:1.6}dt{color:#d4b9af}dd{margin:0 0 8px}form{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px}
.profile-id{display:block;color:#d4b9af;font-variant-numeric:tabular-nums}
main{min-width:0;word-break:keep-all}p{margin:12px 0}
.waiting{display:grid;grid-template-columns:minmax(0,1fr);border-top:1px solid #51453f;padding-top:20px}
.waiting strong{font-size:20px}.pin{width:100%;display:grid;gap:6px;margin:4px 0}
.pin input{font:inherit;width:100%;background:#171412;color:inherit;border:1px solid #796d66;border-radius:7px;padding:10px;min-height:44px}
.other{background:#39302d;width:100%}a{display:inline-flex;align-items:center;min-height:44px}
[role=alert]{color:#ffbbac}@media(max-width:440px){body{padding:12px}main{padding:20px}}
button,a{font:inherit}a{color:#ffbbac}button{color:#fff;background:#a82d23;border:0;border-radius:7px;min-height:44px;padding:8px 14px;cursor:pointer}
label{display:flex;align-items:flex-start;gap:10px;line-height:1.6;cursor:pointer;margin-bottom:10px}input[type=checkbox]{width:20px;height:20px;flex:none;margin:2px 0;accent-color:#a82d23}
button[name=decision][value=deny]{background:#39302d}:focus-visible{outline:2px solid #ffab92;outline-offset:3px}
</style></head><body><main><h1>${heading}</h1>${content}</main></body></html>`;
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function createMcpOAuth(db: DatabaseSync, origin: string, profiles: ConsentProfiles, clientDocuments?: ClientMetadataDocumentOptions) {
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
  // 선택 단계와 승인 단계를 구분하고, 다른 브라우저의 대기를 골라도 현재 프로필은 그대로 둔다.
  const bindConsent = (c: Context, nonce: string, request: string, current: Profile | null, target: Profile | null) =>
    createHmac('sha256', consentSecret)
      .update(JSON.stringify([nonce, request, current?.id, target?.id, target?.name, target?.enrollment, getCookie(c, SESSION_COOKIE)]))
      .digest('base64url');

  const store = sqliteStore(db);
  const mcpUrl = (id: string) => issuer + profiles.path(id);
  const targetFor = (resource: string) => [...profiles.existing(), ...profiles.waiting()].find((item) => mcpUrl(item.id) === resource);
  const resources = mcpResources(
    {
      issuer,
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
          if (grant.resource !== issuer + '/mcp' && grant.resource !== mcpUrl(grant.subject)) throw new InvalidEnrollment();
          if (!grant.extra?.enrollment) return store.saveGrant(grant);
          // hkaimcp가 클라이언트, 승인 코드, PKCE를 검증한 후에만 실행된다.
          // sqliteStore는 동기로 쓰므로 프로필과 최초 연결을 같은 트랜잭션에서 확정한다.
          if (
            grant.extra.platform !== 'muse' ||
            !profiles.complete(grant.subject, () => {
              if (store.saveGrant(grant) !== undefined) throw new Error('동기식 OAuth 저장소가 필요합니다.');
            })
          )
            throw new InvalidEnrollment();
        },
      },
      // client_id가 HTTPS 주소인 클라이언트(OAuth Client ID Metadata Documents, MCP 2025-11-25)는 등록 없이 그 문서로 확인한다.
      clientIdMetadataDocuments: clientDocuments ?? true,
    },
    (path) => targetFor(issuer + path)?.id,
  );
  const oauth = resources.shared;

  // 경로에 지정한 프로필은 저장된 인가 요청에서만 결정한다. 삭제·취소 후에는 공통 주소로 돌아가지 않는다.
  async function pending(id: string) {
    const request = await oauth.pending(id);
    if (!request) return;
    const resource = (await store.getPending(id))?.resource;
    if (!resource) return;
    if (resource === issuer + '/mcp') return { request, target: undefined };
    const target = targetFor(resource);
    if (target) return { request, target };
  }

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
      return (await resources.handle(c, address)) ?? next();
    } catch (err) {
      if (!(err instanceof InvalidEnrollment)) throw err;
      c.header('Cache-Control', 'no-store');
      c.header('Pragma', 'no-cache');
      return c.json({ error: 'invalid_grant', error_description: 'Profile setup expired or was cancelled.' }, 400);
    }
  };

  const consentRoutes = new Hono();
  consentRoutes.use('/oauth/consent', bodyLimit({ maxSize: 8 * 1024 }));

  consentRoutes.use('/oauth/consent', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    // 승인 후 클라이언트로 리디렉트하므로 form-action은 지정하지 않는다.
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
    await next();
  });

  function formFields(c: Context, request: PendingView, current: Profile | null, target: Profile | null) {
    const nonce = randomBytes(32).toString('base64url');
    setCookie(c, nonceCookie, bindConsent(c, nonce, request.id, current, target), { ...cookieOptions, maxAge: 600 });
    return `<input type="hidden" name="request" value="${escapeHtml(request.id)}">
<input type="hidden" name="nonce" value="${nonce}">`;
  }

  function choose(c: Context, request: PendingView, current: Profile | null, waiting: WaitingProfile[], error?: string) {
    const fields = formFields(c, request, current, null);
    const resume = `/oauth/consent?request=${encodeURIComponent(request.id)}&selected=1`;
    const other = `<a href="/?authorize=${encodeURIComponent(resume)}">${waiting.length ? '기존 프로필 선택' : '프로필 선택'}</a>`;
    if (!waiting.length) return c.html(page(`<p>먼저 등용문에서 연결할 프로필을 선택하세요.</p>${other}`));
    const entries = waiting
      .map(
        (profile) => `<form class="waiting" method="post" action="/oauth/consent">
${fields}<input type="hidden" name="enrollment" value="${escapeHtml(profile.id)}">
<div><strong>${escapeHtml(profile.name)}</strong>${profile.enrollment === 'copy' ? ' · 복사본' : ''}
<small class="profile-id">프로필 ID ${escapeHtml(profile.id)}</small></div>
${profile.locked ? pinField : ''}
<button type="submit" name="decision" value="resume">이어서 연결</button></form>`,
      )
      .join('');
    const local = current
      ? `<form method="post" action="/oauth/consent">${fields}
<button type="submit" class="other" name="decision" value="current">${escapeHtml(current.name)} 프로필로 연결</button></form>`
      : other;
    return c.html(
      page(
        `<p>다른 브라우저에서 만들던 프로필입니다.</p>
${error ? `<p role="alert">${escapeHtml(error)}</p>` : ''}${entries}${local}`,
        'Muse 연결 이어가기',
      ),
    );
  }

  async function approval(c: Context, request: PendingView, profile: Profile, current: Profile | null, scoped = false, error?: string) {
    if (profile.enrollment && request.platform !== 'muse') {
      return c.html(page('<p>새 프로필은 Muse에서 연결해 주세요.</p>'), 403);
    }
    if ((await oauth.grants(profile.id)).length >= GRANTS_PER_PROFILE) {
      return c.html(page('<p>연결을 추가하려면 설정에서 기존 OAuth 연결을 해제하세요.</p>'), 409);
    }
    const fields = formFields(c, request, current, profile);
    const requirePin = scoped && profile.id !== current?.id && profile.locked;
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
${fields}
${error ? `<p role="alert">${escapeHtml(error)}</p>` : ''}
${requirePin ? pinField : ''}
${!scoped && profile.id !== current?.id ? `<input type="hidden" name="enrollment" value="${escapeHtml(profile.id)}">` : ''}
${request.scopes.some(({ name }) => name === 'write') ? '<label><input type="checkbox" name="write" value="1">공고·분석·문서·포트폴리오 추가 및 수정, 모의면접 결과 저장, 메모 조회 및 편집, 웹훅 관리 허용</label>' : ''}
<button type="submit" name="decision" value="allow">연결 승인</button>
<button type="submit" name="decision" value="deny" formnovalidate>취소</button>
</form>`),
    );
  }

  consentRoutes.get('/oauth/consent', async (c) => {
    const connection = await pending(c.req.query('request') ?? '');
    if (!connection) return c.html(page('<p>연결 요청이 만료되었습니다. 클라이언트에서 연결을 다시 시작해 주세요.</p>'), 400);
    const { request, target } = connection;
    if (!request.scopes.some(({ name }) => name === 'read' || name === 'deungyongmun')) {
      return c.html(page('<p>조회 권한이 필요합니다. 클라이언트에서 read 범위를 포함해 다시 요청하세요.</p>'), 400);
    }
    const current = profiles.current(c);
    if (target) return approval(c, request, target, current, true);
    const waiting = request.platform === 'muse' ? profiles.waiting().filter((item) => item.id !== current?.id) : [];
    if (!current || (waiting.length && c.req.query('selected') !== '1')) return choose(c, request, current, waiting);
    return approval(c, request, current, current);
  });

  consentRoutes.post('/oauth/consent', async (c) => {
    const body = await c.req.parseBody();
    const nonce = typeof body.nonce === 'string' ? body.nonce : '';
    const cookie = getCookie(c, nonceCookie) ?? '';
    const requestId = typeof body.request === 'string' ? body.request : '';
    const decision = body.decision;
    const current = profiles.current(c);
    const expired = () => c.html(page('<p>승인 요청이 만료되었거나 프로필이 바뀌었습니다. 클라이언트에서 다시 연결해 주세요.</p>'), 400);
    const valid = (target: Profile | null) => NONCE.test(nonce) && NONCE.test(cookie) && same(bindConsent(c, nonce, requestId, current, target), cookie);
    const connection = await pending(requestId);
    if (!connection) return expired();
    const { request, target: scoped } = connection;
    if (scoped && body.enrollment !== undefined) return expired();

    if (decision === 'resume' || decision === 'current') {
      if (scoped || !valid(null) || request.platform !== 'muse') return expired();
      if (decision === 'current') return current ? approval(c, request, current, current) : expired();
      const waiting = profiles.waiting().filter((item) => item.id !== current?.id);
      const target = waiting.find((item) => item.id === body.enrollment);
      if (!target) return expired();
      const check = profiles.unlock(target.id, body.pin);
      if (!check.ok) return choose(c, request, current, waiting, check.error);
      return approval(c, request, target, current);
    }

    const profile =
      scoped ?? (body.enrollment === undefined ? current : request.platform === 'muse' && profiles.waiting().find((item) => item.id === body.enrollment));
    if (!profile || !valid(profile) || (decision !== 'allow' && decision !== 'deny') || (profile.enrollment && request.platform !== 'muse')) return expired();
    const requested = request.scopes.map(({ name }) => name);
    const scopes: string[] = requested.filter((name) => name === 'read' || name === 'deungyongmun');
    if (decision === 'allow' && !scopes.length) return expired();
    if (decision === 'allow' && body.write !== undefined) {
      if (body.write !== '1' || !requested.includes('write')) return expired();
      scopes.push('write');
    }
    if (decision === 'allow' && scoped && scoped.id !== current?.id && scoped.locked) {
      const check = profiles.unlock(scoped.id, body.pin);
      if (!check.ok) return approval(c, request, scoped, current, true, check.error);
    }
    deleteCookie(c, nonceCookie, cookieOptions);
    if (decision === 'allow' && (await oauth.grants(profile.id)).length >= GRANTS_PER_PROFILE) {
      return c.html(page('<p>연결을 추가하려면 설정에서 기존 OAuth 연결을 해제하세요.</p>'), 409);
    }
    // 연결 표시에는 OAuth 서버가 판별한 플랫폼만 쓴다. 읽기·쓰기 권한은 승인한 범위로만 정한다.
    const extra = {
      ...(scoped && { profileAddress: true }),
      ...(request.platform === 'muse' && { platform: request.platform, ...(profile.enrollment && { enrollment: true }) }),
    };
    const destination = decision === 'allow' ? await oauth.approve(requestId, { subject: profile.id, scopes, extra }) : await oauth.deny(requestId);
    return destination ? c.redirect(destination, 303) : expired();
  });

  return {
    origin: issuer,
    publicRoutes,
    consentRoutes,
    mcpUrl,
    endpoint: resources.endpoint,
    async grants(profileId: string) {
      return (await oauth.grants(profileId)).map((grant) => ({
        id: grant.id,
        profileAddress: grant.extra?.profileAddress === true,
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
