import { expect, test } from './fixtures';

test('에이전트 모드에서는 직접 AI 호출 없이 Muse 요청 안내와 MCP 작업을 제공한다', async ({ app, page, request }) => {
  await app.useAgentMode();
  const info = await (await request.get('/api/info')).json();
  expect(info.agentMode).toBe(true);
  expect((await request.get('/api/ai/providers')).status()).toBe(410);
  const job = await request.post('/api/jobs', { data: { company: '가상회사', title: '플랫폼 엔지니어', description: 'Kubernetes 운영과 자동화 경험' } });
  await expect(job).toBeOK();
  const id = (await job.json()).id;
  expect((await request.post(`/api/jobs/${id}/requirements`, { data: {} })).status()).toBe(410);
  await app.open('#/jobs');
  await page.getByRole('button', { name: '공고 추가', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Muse로 공고 찾기·등록' })).toBeVisible();
  await page.getByRole('button', { name: 'Muse로 공고 찾기·등록' }).click();
  await expect(page.getByRole('dialog', { name: 'Muse로 공고 찾기·등록' })).toContainText('get_workspace');
  await expect(page.getByRole('dialog', { name: 'Muse로 공고 찾기·등록' }).getByRole('button', { name: '요청 복사' })).toBeVisible();
});
