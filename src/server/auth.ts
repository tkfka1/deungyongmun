// 접속 보호.
// 1) 루프백으로 열면: Host 헤더가 localhost 계열이어야 한다 (DNS 리바인딩 차단).
// 2) 토큰이 있으면: 쿠키나 Bearer 토큰이 맞아야 한다.
// 3) 값을 바꾸는 요청은 Origin이 같은 주소여야 한다 (다른 사이트에서 보낸 요청 차단).
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { escapeHtml } from '../shared/render.js';
import { isLoopbackHost } from './config.js';

export const SESSION_COOKIE = 'dym_session';

function sessionValue(token: string): string {
  return createHash('sha256').update(`deungyongmun-session:${token}`).digest('base64url');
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
  token: string | null;
}

function isAuthenticated(c: Context, token: string): boolean {
  const cookie = getCookie(c, SESSION_COOKIE);
  if (cookie && safeEqual(cookie, sessionValue(token))) return true;
  const header = c.req.header('authorization');
  if (header?.startsWith('Bearer ') && safeEqual(header.slice(7), token)) return true;
  return false;
}

export function authMiddleware({ bindHost, token }: AuthOptions): MiddlewareHandler {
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

    if (!token) return next();

    const path = c.req.path;
    if (path === '/login') return next();
    if (isAuthenticated(c, token)) return next();

    if (path.startsWith('/api/')) return c.json({ error: '로그인이 필요합니다.' }, 401);
    return c.redirect('/login');
  };
}

const LOGIN_PAGE = (message: string) => `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>등용문 로그인</title>
<style>body{font-family:system-ui,'Noto Sans KR',sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#f3f4f6}
form{background:#fff;padding:28px;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.08);width:320px}
h1{font-size:18px;margin:0 0 12px}input{width:100%;padding:10px;border:1px solid #d1d5db;border-radius:8px;box-sizing:border-box}
button{margin-top:12px;width:100%;padding:10px;border:0;border-radius:8px;background:#0f766e;color:#fff;font-size:14px}
p{color:#b91c1c;font-size:13px;min-height:1em}</style></head>
<body><form method="post" action="/login"><h1>등용문</h1>
<input name="token" type="password" placeholder="접속 토큰" autocomplete="current-password" autofocus>
<p>${escapeHtml(message)}</p><button type="submit">들어가기</button></form></body></html>`;

/** GET /login?token=... 또는 POST /login (폼) 으로 쿠키를 받는다. */
export function loginRoutes(token: string | null) {
  const accept = (c: Context, candidate: string | undefined) => {
    if (!token) return c.redirect('/');
    if (candidate && safeEqual(candidate, token)) {
      setCookie(c, SESSION_COOKIE, sessionValue(token), {
        httpOnly: true,
        sameSite: 'Strict',
        path: '/',
        secure: c.req.header('x-forwarded-proto') === 'https' || c.req.url.startsWith('https:'),
        maxAge: 60 * 60 * 24 * 30,
      });
      return c.redirect('/');
    }
    return c.html(LOGIN_PAGE(candidate ? '토큰이 맞지 않습니다.' : ''), candidate ? 401 : 200);
  };
  return {
    get: (c: Context) => accept(c, c.req.query('token')),
    post: async (c: Context) => {
      const body = await c.req.parseBody();
      return accept(c, typeof body.token === 'string' ? body.token : undefined);
    },
  };
}
