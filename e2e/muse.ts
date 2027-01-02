import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { expect, type BrowserContext, type Page } from '@playwright/test';

export async function signIn(page: Page) {
  await expect(await page.request.post('/__e2e/reset?agent=1&muse=1')).toBeOK();
  await expect(await page.request.post('/login', { form: { username: 'e2e', password: 'local-test-only' } })).toBeOK();
}

export async function approveMuse(
  page: Page,
  target: string | { shared?: boolean; context?: BrowserContext; prepare: (consent: Page) => Promise<string> },
  mode: 'read' | 'write' | 'impostor',
) {
  const profiles = await page.request.get('/api/profiles');
  const base = new URL(profiles.url()).origin;
  const shared = typeof target !== 'string' && target.shared;
  const serverUrl: string = shared ? `${base}/mcp` : (await profiles.json()).enrollment.mcpUrl;
  if (!shared) {
    const endpoint = new URL(serverUrl);
    expect(endpoint.origin).toBe(base);
    expect(endpoint.pathname).toMatch(/^\/mcp\/p\/[a-f0-9]{32}$/);
    expect(serverUrl).toBe(`${base}${endpoint.pathname}`);
  }
  const host = mode === 'impostor' ? 'other.example.org' : 'connectors.muse.ai';
  // e2e/server.ts의 MUSE_CALLBACK과 같다. 서버와 다른 루프백 포트라야 hkaimcp가 허용한다.
  const callback = `http://127.0.0.1:${Number(new URL(base).port) + 1}/callback`;
  let client: Awaited<ReturnType<OAuthClientProvider['clientInformation']>>;
  let url = '';
  let verifier = '';
  let accessToken = '';
  const provider: OAuthClientProvider = {
    clientMetadataUrl: `https://${host}/oauth/client.json`,
    redirectUrl: callback,
    clientMetadata: { client_name: 'Muse', redirect_uris: [callback], token_endpoint_auth_method: 'none' },
    clientInformation: () => client,
    saveClientInformation: (info) => {
      client = info;
    },
    tokens: () => undefined,
    saveTokens: (tokens) => {
      accessToken = tokens.access_token;
    },
    redirectToAuthorization: (destination) => {
      url = destination.href;
    },
    saveCodeVerifier: (code) => {
      verifier = code;
    },
    codeVerifier: () => verifier,
  };
  expect(await auth(provider, { serverUrl })).toBe('REDIRECT');
  expect(new URL(url).searchParams.get('resource')).toBe(serverUrl);
  // 승인 뒤 브라우저는 Muse 응답 주소로 간다. e2e/server.ts가 그 포트에서 'OK'로 답한다.
  const context = typeof target === 'string' ? page.context() : (target.context ?? page.context());
  const consent = await context.newPage();
  try {
    const response = await consent.goto(url);
    if (mode === 'impostor') {
      expect(response?.status()).toBe(403);
      await expect(consent.locator('body')).toContainText('새 프로필은 Muse에서 연결해 주세요.');
      await expect(consent.getByRole('button', { name: '연결 승인' })).toHaveCount(0);
      return;
    }
    const id = typeof target === 'string' ? target : await target.prepare(consent);
    await expect(consent.getByRole('main')).toContainText('Meta Muse');
    await expect(consent.getByRole('main')).toContainText(id);
    const write = consent.getByRole('checkbox');
    await expect(write).not.toBeChecked();
    if (mode === 'write') await write.check();
    await consent.getByRole('button', { name: '연결 승인' }).click();
    await consent.waitForURL(`${callback}**`, { waitUntil: 'commit' });
    const code = new URL(consent.url()).searchParams.get('code');
    expect(code).toBeTruthy();
    const state = await (await page.request.get('/api/profiles')).json();
    expect(state.current).toBeNull();
    expect(state.enrollment.id).toBe(id);
    expect(state.profiles).not.toContainEqual(expect.objectContaining({ id }));
    expect(await auth(provider, { serverUrl, authorizationCode: code! })).toBe('AUTHORIZED');
    return accessToken;
  } finally {
    await consent.close();
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  }
}
