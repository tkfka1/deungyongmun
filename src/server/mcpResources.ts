// hkaimcp의 인가 서버 한 개는 resource 한 개를 검증한다. 발급자와 클라이언트 저장소는 공유하되
// 주소별로 resource를 고정한다. 기존 /mcp를 사용하는 연결은 그대로 유지한다.
import { createOAuthServer, createRateLimiter, defaultRateLimits, hashToken, type OAuthServerOptions } from 'hkaimcp/oauth';
import type { Context } from 'hono';

const metadata = '/.well-known/oauth-protected-resource';
const scopedPath = /^\/mcp\/p\/[0-9a-f]{32}$/;

export function mcpResources(options: Omit<OAuthServerOptions, 'resource'>, owner: (path: string) => string | undefined) {
  const { issuer, store } = options;
  const legacy = issuer + '/mcp';
  const limiter = createRateLimiter(defaultRateLimits);
  const build = (resource: string) => createOAuthServer({ ...options, resource, rateLimits: false });
  const shared = build(legacy);

  function endpoint(path: string) {
    if (path === '/mcp') return { server: shared, profileId: undefined };
    if (!scopedPath.test(path)) return;
    const profileId = owner(path);
    if (profileId) return { server: build(issuer + path), profileId };
  }

  // 인가 코드와 갱신 토큰의 발급 대상을 먼저 조회한다. 요청자가 다른 resource를 보내면
  // hkaimcp가 코드 소비/갱신 전에 거부한다. resource를 생략해도 대상은 바뀌지 않는다.
  async function tokenResource(request: Request) {
    const params = new URLSearchParams(await request.clone().text());
    if (params.getAll('resource').length > 1) return null;
    if (params.get('grant_type') === 'authorization_code') {
      return (await store.findCode?.(hashToken(params.get('code') ?? '')))?.resource;
    }
    if (params.get('grant_type') === 'refresh_token') {
      return (await store.findGrantByRefresh(hashToken(params.get('refresh_token') ?? '')))?.resource;
    }
  }

  async function handle(c: Context, address?: string) {
    const url = new URL(c.req.url);
    const path = url.pathname;
    if (path.startsWith(metadata + '/mcp/')) {
      const target = endpoint(path.slice(metadata.length));
      return target ? target.server.handle(c.req.raw) : c.notFound();
    }
    if (!shared.paths.includes(path)) return;
    if (address && c.req.method !== 'OPTIONS') {
      const name = path.slice(1);
      if (name === 'register' || name === 'authorize' || name === 'token' || name === 'revoke') {
        const wait = limiter.hit(name, address);
        if (wait !== undefined) {
          c.header('Retry-After', String(wait));
          c.header('Cache-Control', 'no-store');
          c.header('Access-Control-Allow-Origin', '*');
          return c.json({ error: 'too_many_requests' }, 429);
        }
      }
    }
    let resource: string | undefined | null;
    if (path === '/authorize') {
      const targets = url.searchParams.getAll('resource');
      resource = targets.length > 1 ? null : targets[0] || legacy;
    } else if (path === '/token' && c.req.method === 'POST') {
      resource = await tokenResource(c.req.raw);
    }
    if (resource === undefined || resource === legacy) return shared.handle(c.req.raw);
    const target = resource?.startsWith(issuer + '/') && endpoint(resource.slice(issuer.length));
    if (!target) {
      c.header('Cache-Control', 'no-store');
      c.header('Access-Control-Allow-Origin', '*');
      return c.json({ error: 'invalid_target' }, 400);
    }
    return target.server.handle(c.req.raw);
  }

  return { shared, endpoint, handle };
}
