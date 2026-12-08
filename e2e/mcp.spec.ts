import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, test } from './fixtures';

test('프로필에서 발급한 MCP 키는 이력서 조회에 쓰이고 폐기하면 즉시 종료된다', async ({ app, page }) => {
  await app.open('#/settings');
  const panel = page.getByRole('region', { name: 'MCP 연결' });
  const url = await panel.getByLabel('서버 주소').inputValue();
  const remote = new URL(url);
  const noKey = await page.request.post(url, { data: {} });
  expect(noKey.status()).toBe(401);

  await panel.getByRole('button', { name: '연결 키 발급' }).click();
  const keyInput = panel.getByLabel('연결 키', { exact: true });
  await expect(keyInput).toBeVisible();
  const key = await keyInput.inputValue();
  const headers = { Authorization: `Bearer ${key}` };
  expect((await page.request.post(url, { headers: { ...headers, Origin: 'https://elsewhere.invalid' }, data: {} })).status()).toBe(403);

  const another = await page.request.post('/api/profiles', { data: { name: 'MCP 격리 확인' } });
  expect(another.status()).toBe(201);
  const privateResume = await page.request.post('/api/editor/resumes', { data: { title: '다른 프로필 문서' } });
  const { id } = await privateResume.json();
  expect((await page.request.get('/api/mcp/key')).status()).toBe(200);
  expect(await (await page.request.get('/api/mcp/key')).json()).toEqual({ createdAt: null });

  const client = new Client({ name: 'dym-e2e', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(remote, { requestInit: { headers } }));
  try {
    expect((await client.listTools()).tools.map((tool) => tool.name)).toContain('list_resumes');
    const result = await client.callTool({ name: 'list_resumes' });
    expect(JSON.stringify(result.content)).toContain('예시 이력서');
    expect((await client.callTool({ name: 'get_resume', arguments: { id } })).isError).toBe(true);
  } finally {
    await client.close();
  }

  await page.request.post('/api/profiles/default/select', { data: {} });
  await page.reload();
  await expect(keyInput).toHaveCount(0);
  await panel.getByRole('button', { name: '연결 키 폐기' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '연결 키 폐기' }).click();
  await expect(panel.getByRole('button', { name: '연결 키 발급' })).toBeEnabled();
  expect((await page.request.post(url, { headers, data: {} })).status()).toBe(401);
});
