// 접속 보호.
// 1) 루프백으로 열면: Host 헤더가 localhost 계열이어야 한다 (DNS 리바인딩 차단).
// 2) 계정 인증이 켜져 있으면 서명한 세션 쿠키를 확인한다.
// 3) 값을 바꾸는 요청은 Origin이 같은 주소여야 한다 (다른 사이트에서 보낸 요청 차단).
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { bodyLimit } from 'hono/body-limit';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { escapeHtml } from '../shared/render.js';
import { changeAccountPassword, isLoopbackHost, validPassword, type Account } from './config.js';

export const SESSION_COOKIE = 'dym_session';
export const PROFILE_COOKIE = 'dym_profile';

const SESSION_SECONDS = 60 * 60 * 24 * 30;
const scryptAsync = promisify(scrypt);

function signature(key: Buffer, payload: string): string {
  return createHmac('sha256', key).update(payload).digest('base64url');
}

function newSession(account: Account): string {
  const expires = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  const payload = `${expires}.${randomBytes(24).toString('base64url')}`;
  return `${payload}.${signature(account.sessionKey, payload)}`;
}

function setSession(c: Context, account: Account): void {
  setCookie(c, SESSION_COOKIE, newSession(account), {
    httpOnly: true,
    sameSite: 'Strict',
    path: '/',
    secure: c.req.header('x-forwarded-proto') === 'https' || c.req.url.startsWith('https:'),
    maxAge: SESSION_SECONDS,
  });
  c.header('Cache-Control', 'no-store');
}

async function passwordMatches(account: Account, candidate: string): Promise<boolean> {
  if (candidate.length > 256) return false;
  const hash = (await scryptAsync(candidate, account.salt, 32)) as Buffer;
  return timingSafeEqual(hash, account.passwordHash);
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function hostname(hostHeader: string): string {
  // [::1]:4747 → ::1, localhost:4747 → localhost
  if (hostHeader.startsWith('[')) return hostHeader.slice(1, hostHeader.indexOf(']'));
  return hostHeader.split(':')[0]!;
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface AuthOptions {
  bindHost: string;
  account: Account | null;
  oauthLogin?: boolean;
}

function isAuthenticated(c: Context, account: Account): boolean {
  const cookie = getCookie(c, SESSION_COOKIE);
  if (!cookie || !/^\d{10}\.[a-zA-Z0-9_-]{32}\.[a-zA-Z0-9_-]{43}$/.test(cookie)) return false;
  const [expires, nonce, sig] = cookie.split('.') as [string, string, string];
  return Number(expires) > Date.now() / 1000 && safeEqual(sig, signature(account.sessionKey, `${expires}.${nonce}`));
}

export function authMiddleware({ bindHost, account, oauthLogin }: AuthOptions): MiddlewareHandler {
  const loopbackOnly = isLoopbackHost(bindHost);
  return async (c, next) => {
    const hostHeader = c.req.header('host') ?? '';
    if (loopbackOnly && !isLoopbackHost(hostname(hostHeader))) {
      return c.text('허용되지 않은 Host입니다.', 403);
    }

    if (UNSAFE_METHODS.has(c.req.method)) {
      const origin = c.req.header('origin');
      // 일부 브라우저는 폼 제출 때 Origin을 "null"로 보낸다. 그때는 브라우저가 붙이는 Sec-Fetch-Site로 같은 출처인지 본다.
      if (origin === 'null') {
        if (c.req.header('sec-fetch-site') !== 'same-origin') return c.json({ error: '다른 출처에서 보낸 요청은 받지 않습니다.' }, 403);
      } else if (origin) {
        let originHost = '';
        try {
          originHost = new URL(origin).host;
        } catch {
          /* 잘못된 Origin */
        }
        if (originHost !== hostHeader) return c.json({ error: '다른 출처에서 보낸 요청은 받지 않습니다.' }, 403);
      }
    }

    if (!account) return next();

    const path = c.req.path;
    if (path === '/login') return next();
    if (isAuthenticated(c, account)) return next();

    if (path.startsWith('/api/')) return c.json({ error: '로그인이 필요합니다.' }, 401);
    if (oauthLogin && path === '/oauth/authorize' && c.req.method === 'GET') {
      const next = oauthReturn(path + new URL(c.req.url).search);
      if (next) return c.redirect('/login?' + new URLSearchParams({ next }));
    }
    return c.redirect('/login');
  };
}

function oauthReturn(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2600 || /\p{Cc}/u.test(value) || !value.startsWith('/oauth/authorize?')) return '';
  const url = new URL(value, 'https://local.invalid');
  return url.pathname === '/oauth/authorize' && !url.hash ? url.pathname + url.search : '';
}

const LOGIN_PAGE = (message: string, next: string) => `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>등용문 로그인</title>
<style>
*{box-sizing:border-box}body{font-family:system-ui,sans-serif;margin:0;background:#13100f;color:#faf6f2;min-height:100vh;display:grid;place-items:center;padding:20px}
main{width:min(100%,380px);background:#201b19;border:1px solid #51453f;border-radius:14px;padding:28px}h1{margin:0 0 24px;font-size:26px}
form{display:grid;gap:10px}label{font-size:14px;font-weight:600}input,button{width:100%;min-height:44px;border-radius:7px;font:inherit;padding:10px 12px}
input{color:inherit;background:#171412;border:1px solid #796d66;margin-bottom:6px}button{margin-top:8px;background:#a82d23;color:#fff;border:0;cursor:pointer;font-weight:700}
:focus-visible{outline:2px solid #ffab92;outline-offset:3px}.error{margin:0;color:#ffbbac;font-size:14px}
</style></head>
<body><main><h1>등용문 로그인</h1><form method="post" action="/login">
${next ? `<input type="hidden" name="next" value="${escapeHtml(next)}">` : ''}
<label for="login-username">아이디</label>
<input id="login-username" name="username" autocomplete="username" maxlength="64" required>
<label for="login-password">비밀번호</label>
<input id="login-password" name="password" type="password" autocomplete="current-password" maxlength="256" required>
${message ? `<p class="error" role="alert">${escapeHtml(message)}</p>` : ''}
<button type="submit">로그인</button>
</form></main></body></html>`;

export function loginRoutes(account: Account | null) {
  // 이 서비스의 로그인 계정은 하나다. 프록시에서 전달한 IP 헤더는 제한 키로 쓰지 않는다.
  let attempts = 0;
  let retryAt = 0;
  const retryMessage = '인증 시도가 너무 많습니다. 잠시 뒤 다시 시도해 주세요.';
  function takeAttempt(c: Context): boolean {
    const now = Date.now();
    if (now >= retryAt) {
      attempts = 0;
      retryAt = now + 60_000;
    }
    if (attempts >= 8) {
      c.header('Retry-After', String(Math.ceil((retryAt - now) / 1000)));
      return false;
    }
    attempts++;
    return true;
  }

  function page(c: Context, message = '', status: 200 | 401 | 429 = 200, next = oauthReturn(c.req.query('next'))) {
    c.header('Cache-Control', 'no-store');
    return c.html(LOGIN_PAGE(message, next), status);
  }

  return {
    limit: bodyLimit({ maxSize: 4096 }),
    get: (c: Context) => (account ? page(c) : c.redirect('/')),
    post: async (c: Context) => {
      if (!account) return c.redirect('/');
      const body = await c.req.parseBody();
      const username = typeof body.username === 'string' ? body.username : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const next = oauthReturn(body.next);
      if (!takeAttempt(c)) return page(c, retryMessage, 429, next);
      if (username.length <= 64 && (await passwordMatches(account, password)) && safeEqual(username, account.username)) {
        attempts = 0;
        setSession(c, account);
        deleteCookie(c, PROFILE_COOKIE, { path: '/' });
        return c.redirect(next || '/');
      }
      return page(c, '아이디 또는 비밀번호가 올바르지 않습니다.', 401, next);
    },
    changePassword: async (c: Context) => {
      if (!account?.passwordFile) return c.json({ error: '이 계정의 비밀번호를 변경할 수 없습니다.' }, 404);
      const body = await c.req.json().catch(() => null);
      const current: unknown = body?.currentPassword;
      const next: unknown = body?.newPassword;
      if (typeof current !== 'string' || !current || current.length > 256) {
        return c.json({ error: '현재 비밀번호를 입력해 주세요.' }, 400);
      }
      if (typeof next !== 'string' || !validPassword(next)) {
        return c.json({ error: '새 비밀번호는 4~256자로 입력해 주세요.' }, 400);
      }
      if (current === next) return c.json({ error: '현재 비밀번호와 다른 비밀번호를 입력해 주세요.' }, 400);
      if (!takeAttempt(c)) return c.json({ error: retryMessage }, 429);
      const key = account.sessionKey;
      const valid = await passwordMatches(account, current);
      if (key !== account.sessionKey || !isAuthenticated(c, account)) return c.json({ error: '다시 로그인해 주세요.' }, 401);
      if (!valid) return c.json({ error: '현재 비밀번호가 올바르지 않습니다.' }, 400);
      try {
        changeAccountPassword(account, current, next);
      } catch {
        return c.json({ error: '비밀번호 파일을 저장할 수 없습니다.' }, 500);
      }
      attempts = 0;
      setSession(c, account);
      return c.body(null, 204);
    },
  };
}
