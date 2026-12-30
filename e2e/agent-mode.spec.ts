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

test('Muse 작성 요청을 Esc나 취소로 닫아도 원래 공고가 열린 상태로 남는다', async ({ app, page, request }) => {
  await app.useAgentMode();
  const job = await request.post('/api/jobs', { data: { company: '가상서점', title: '서비스 개발자', description: '주문 시스템 개발' } });
  await expect(job).toBeOK();
  const { id } = await job.json();
  await app.open(`#/jobs/${id}`);
  const detail = page.getByRole('dialog', { name: /가상서점/ });
  const prompt = page.getByRole('dialog', { name: 'Muse로 작성', exact: true });
  for (const action of ['Escape', '취소']) {
    await detail.getByRole('button', { name: 'Muse로 작성' }).click();
    await expect(prompt.getByRole('textbox')).toHaveValue(new RegExp(id));
    if (action === 'Escape') await page.keyboard.press('Escape');
    else await prompt.getByRole('button', { name: '취소' }).click();
    await expect(prompt).toBeHidden();
    await expect(detail.getByRole('button', { name: '공고 닫기' })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`#/jobs/${id}$`));
  }
  await detail.getByRole('button', { name: '공고 닫기' }).click();
  await expect(page).toHaveURL(/#\/jobs$/);
});
