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
