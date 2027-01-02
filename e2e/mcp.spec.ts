import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { expect, test } from './fixtures';

test('프로필에서 발급한 MCP 키는 이력서 조회에 쓰이고 폐기하면 즉시 종료된다', async ({ app, page }) => {
  await app.open('#/settings');
  const panel = page.getByRole('region', { name: 'MCP 연결' });
  const url = await panel.getByLabel('서버 주소').inputValue();
  const remote = new URL(url);
  const noKey = await page.request.post(url, { data: {} });
  expect(noKey.status()).toBe(401);

  await panel.getByRole('button', { name: '연결 키 발급' }).click();
  await panel.getByLabel('클라이언트 이름').fill('Codex 테스트');
  await panel.getByRole('button', { name: '발급', exact: true }).click();
  const keyInput = panel.getByLabel('연결 키', { exact: true });
  await expect(keyInput).toBeVisible();
  const key = await keyInput.inputValue();
  const headers = { Authorization: `Bearer ${key}` };
  expect((await page.request.post(url, { headers: { ...headers, Origin: 'https://elsewhere.invalid' }, data: {} })).status()).toBe(403);

  const legacy = await page.request.post('/api/mcp/key', { data: {} });
  expect(legacy.status()).toBe(201);
  const legacyToken = (await legacy.json()).key;
  const legacyClient = new Client({ name: 'dym-legacy-e2e', version: '1.0.0' });
  await legacyClient.connect(new StreamableHTTPClientTransport(remote, { requestInit: { headers: { Authorization: `Bearer ${legacyToken}` } } }));
  await legacyClient.close();

  const another = await page.request.post('/api/profiles', { data: { name: 'MCP 격리 확인' } });
  expect(another.status()).toBe(201);
  const privateResume = await page.request.post('/api/editor/resumes', { data: { title: '다른 프로필 문서' } });
  const { id } = await privateResume.json();
  expect((await page.request.get('/api/mcp/key')).status()).toBe(200);
  expect(await (await page.request.get('/api/mcp/keys')).json()).toEqual([]);

  const client = new Client({ name: 'dym-e2e', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(remote, { requestInit: { headers } }));
  try {
    expect((await client.listTools()).tools.map((tool) => tool.name)).toContain('list_resumes');
    const events = await client.request({ method: 'events/list' }, z.object({ events: z.array(z.object({ name: z.string() })) }));
    expect(events.events.map(({ name }) => name)).toContain('document.created');
    const result = await client.callTool({ name: 'list_resumes' });
    expect(JSON.stringify(result.content)).toContain('예시 이력서');
    expect((await client.callTool({ name: 'get_resume', arguments: { id } })).isError).toBe(true);
  } finally {
    await client.close();
  }

  await page.request.post('/api/profiles/default/select', { data: {} });
  await page.reload();
  await expect(keyInput).toHaveCount(0);
  await panel.getByRole('button', { name: 'Codex 테스트 연결 키 폐기' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '연결 키 폐기' }).click();
  await expect(panel.getByRole('button', { name: '연결 키 발급' })).toBeEnabled();
  await expect(panel.getByRole('button', { name: 'Codex 테스트 연결 키 폐기' })).toHaveCount(0);
  expect((await page.request.post(url, { headers, data: {} })).status()).toBe(401);
  await expect(panel.getByText('기존 연결 키', { exact: true })).toBeVisible();
  const stillConnected = new Client({ name: 'dym-legacy-e2e', version: '1.0.0' });
  await stillConnected.connect(new StreamableHTTPClientTransport(remote, { requestInit: { headers: { Authorization: `Bearer ${legacyToken}` } } }));
  await stillConnected.close();
});

test('에이전트 설정은 현재 프로필의 Muse 연결, 요청 예시, 승인한 권한을 보여 준다', async ({ app, page }) => {
  await app.useAgentMode();
  await app.open('#/settings');
  const panel = page.getByRole('region', { name: 'MCP 연결' });
  await expect(panel).toContainText('「나」 프로필');
  await expect(page.getByRole('heading', { name: 'AI 연결' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Meta Muse' })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel).toContainText('DYM_MCP_ORIGIN');
  await expect(panel.getByLabel('OAuth 서버 주소')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '연결 키 발급' })).toHaveCount(0);
  const prompt = panel.getByLabel('Muse에 붙여 넣을 문장');
  await expect(prompt).toHaveValue(/get_workspace/);
  const task = panel.getByRole('combobox', { name: 'Muse에서 할 일' });
  await task.selectOption({ label: '맞춤 이력서' });
  await expect(prompt).toHaveValue(/get_resume_format.*save_resume/);
  await expect(panel).toContainText('저장하려면 수정 권한이 필요합니다.');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await panel.getByRole('button', { name: '요청 복사' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(await prompt.inputValue());
  await task.selectOption({ label: '정기 알림 확인' });
  await expect(prompt).toHaveValue(/30분.*list_unread_activity/);

  const createdAt = '2026-01-01T00:00:00Z';
  const mcpUrl = 'https://dym.example.org/mcp/p/0123456789abcdef0123456789abcdef';
  await page.route('**/api/mcp/oauth', async (route) => {
    expect(route.request().headers()['x-dym-profile']).toBe('default');
    await route.fulfill({
      json: {
        issuer: 'https://dym.example.org',
        mcpUrl,
        grants: [
          { id: 'reader', name: '조회용', host: 'reader.example.org', write: false, createdAt },
          { id: 'editor', name: '편집용', host: 'editor.example.org', write: true, createdAt, lastPoll: createdAt },
        ],
      },
    });
  });
  await panel.getByRole('button', { name: 'OAuth 연결 새로고침' }).click();
  await expect(panel.getByLabel('OAuth 서버 주소')).toHaveValue(mcpUrl);
  const grants = panel.getByRole('list', { name: '승인된 OAuth 연결' });
  await expect(grants.getByRole('listitem').filter({ hasText: 'reader.example.org' })).toContainText('읽기 전용');
  await expect(grants.getByRole('listitem').filter({ hasText: 'editor.example.org' })).toContainText('읽기 및 수정');
  await expect(grants).toContainText('정기 확인');
  await app.expectAccessible();
  await page.setViewportSize({ width: 320, height: 760 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.route('**/api/mcp/oauth/editor', async (route) => {
    expect(route.request().method()).toBe('DELETE');
    expect(route.request().headers()['x-dym-profile']).toBe('default');
    await route.fulfill({ status: 204 });
  });
  await grants.getByRole('button', { name: '편집용 OAuth 연결 해제' }).click();
  await app.dialog.getByRole('button', { name: '연결 해제' }).click();
  await expect(grants.getByRole('listitem')).toHaveCount(1);
  await expect(grants).toContainText('조회용');
});

test('수정은 명시적으로 허용한 MCP 키에서만 가능하고 이전 탭은 바뀐 프로필에 키를 발급하지 못한다', async ({ app, page }) => {
  await page.request.post('/__e2e/reset?agent=1&existing=1');
  await expect(await page.request.post('/api/profiles/default/select', { data: {} })).toBeOK();
  await app.open('#/settings');
  const panel = page.getByRole('region', { name: 'MCP 연결' });
  await panel.getByRole('button', { name: '직접 만든 봇' }).click();
  const server = new URL(await panel.getByLabel('서버 주소').inputValue());
  const issue = panel.getByRole('button', { name: '연결 키 발급' });
  const write = panel.getByRole('checkbox', { name: /수정 권한 허용/ });
  const submit = panel.getByRole('button', { name: '발급', exact: true });
  await issue.click();
  await write.check();
  await panel.getByRole('button', { name: '취소' }).click();
  for (const allow of [true, false]) {
    await issue.click();
    await expect(write).not.toBeChecked();
    const name = allow ? '편집용' : '조회용';
    await panel.getByLabel('클라이언트 이름').fill(name);
    if (allow) await write.check();
    await submit.click();
    const key = await panel.getByLabel('연결 키', { exact: true }).inputValue();
    const client = new Client({ name: 'dym-agent-e2e', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(server, { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    try {
      const result = await client.callTool({ name: 'get_workspace' });
      const content = z.array(z.object({ text: z.string() })).parse(result.content);
      expect(JSON.parse(content[0]!.text)).toMatchObject({ profile: '나', write: allow });
      const tools = (await client.listTools()).tools.map(({ name }) => name);
      expect(tools.includes('save_resume')).toBe(allow);
    } finally {
      await client.close();
    }
    await panel.getByRole('button', { name: '완료' }).click();
    await expect(panel.getByLabel('연결 키', { exact: true })).toHaveCount(0);
    const row = panel.getByRole('listitem').filter({ hasText: name });
    await expect(row).toContainText(allow ? '읽기 및 수정' : '읽기 전용');
  }
  await issue.click();
  await panel.getByLabel('클라이언트 이름').fill('다른 탭에서 프로필 변경');
  await write.check();
  await expect(await page.request.post('/api/profiles/existing/select', { data: {} })).toBeOK();
  const blocked = page.waitForResponse((response) => response.url().endsWith('/api/mcp/keys') && response.request().method() === 'POST');
  await submit.click();
  expect((await blocked).status()).toBe(409);
  await expect(page.getByRole('heading', { level: 1, name: 'Muse 연결' })).toBeVisible();
  await expect(page.getByText('새 프로필', { exact: true })).toBeVisible();
  expect(await (await page.request.get('/api/mcp/keys')).json()).toEqual([]);
});

test.describe('에이전트 처음 설정', () => {
  test.use({ firstVisit: true });
  test('제공자 설정 없이 현재 프로필의 MCP 설정으로 이동한다', async ({ app, page }) => {
    await app.useAgentMode();
    await app.open('#/welcome');
    await expect(page.getByRole('heading', { name: 'AI 연결' })).toHaveCount(0);
    await expect(page.getByRole('radio', { name: /가져오기/ })).toHaveCount(0);
    await page.getByRole('radio', { name: /에이전트 연결/ }).check();
    await page.getByRole('button', { name: 'MCP 연결 설정으로 이동' }).click();
    await expect(page).toHaveURL(/#\/settings$/);
    await expect(page.getByRole('heading', { name: 'Muse 맞춤 커넥터 설정' })).toBeVisible();
  });
});
