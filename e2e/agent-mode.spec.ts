import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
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

test('공고에서 Muse 질문을 복사하고 연결 없이 쓸 요약을 별도로 확인한다', async ({ app, page, request }) => {
  await app.useAgentMode();
  await page.setViewportSize({ width: 320, height: 760 });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const target = await request.post('/api/jobs', {
    data: {
      company: '가상서점',
      title: '서비스 개발자',
      url: 'https://example.org/job?token=private',
      description: 'Kubernetes 클러스터 관리\n내부 메모: 비공개 원문',
    },
  });
  const { id } = await target.json();
  const calls: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET' || !r.url().startsWith('http://127.0.0.1:')) calls.push(r.method());
  });
  await app.open('#/jobs');
  await page.getByRole('list', { name: '공고 목록' }).getByRole('link').click();
  const job = page.getByRole('dialog', { name: /가상서점/ });
  const ask = job.getByRole('button', { name: 'Muse에 묻기' });
  await expect(ask).toHaveAttribute('aria-expanded', 'false');
  await ask.click();
  const panel = job.getByRole('region', { name: '공고 검토' });
  const question = panel.getByLabel('Muse에 물어볼 내용');
  await question.fill('운영 경험이 충분할까?');
  const copy = panel.getByRole('button', { name: '질문 복사' });
  await copy.click();
  await expect(panel.getByText('복사됨')).toBeVisible();
  const read = () => page.evaluate(() => navigator.clipboard.readText());
  const prompt = await read();
  for (const word of ['get_workspace', '"나"', id, 'get_job', 'get_career', 'analyze_job', '운영 경험이 충분할까?', 'save_job_review'])
    expect(prompt).toContain(word);
  expect(prompt).not.toMatch(/비공개|example.org|Kubernetes/);
  const link = panel.getByRole('link', { name: 'Muse 열기' });
  await expect(link).toHaveAttribute('href', 'https://muse.ai/');
  await expect(link).toHaveAttribute('rel', /noreferrer/);
  await panel.getByRole('button', { name: '연결 없이' }).click();
  const preview = panel.getByLabel('Muse에 붙여 넣을 문장');
  await expect(preview).toHaveValue(/가상서점 · 서비스 개발자/);
  await copy.click();
  await expect.poll(read).toBe(await preview.inputValue());
  expect(await read()).not.toMatch(/비공개|example.org|get_workspace|analyze_job/);
  expect(await read()).not.toContain(id);
  expect(await job.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await app.expectAccessible();
  await ask.click();
  await expect(panel).toBeHidden();
  expect(calls).toEqual([]);
});

test('공고 찾기 요청은 원문 확인과 등록 전 사전 검토를 포함한다', async ({ app, page }) => {
  await app.useAgentMode();
  await app.open('#/jobs');
  await page.getByRole('button', { name: '공고 관리' }).click();
  await page.getByRole('menuitem', { name: 'Muse로 공고 찾기' }).click();
  const prompt = await page.getByRole('dialog', { name: 'Muse로 공고 찾기' }).getByRole('textbox').inputValue();
  for (const word of ['search_wanted_jobs', 'search_company_jobs', 'screen_job', '마감', 'register_job']) expect(prompt).toContain(word);
});

test('Muse 정기 검토를 취소하고 다시 요청하면 MCP로 저장한 의견이 공고 안에 표시된다', async ({ app, page, request }) => {
  await app.useAgentMode();
  await page.setViewportSize({ width: 390, height: 800 });
  const target = await request.post('/api/jobs', { data: { company: '가상마켓', title: '인프라 엔지니어', description: '장애 대응 및 배포 자동화' } });
  const { id } = await target.json();
  await app.open(`#/jobs/${id}`);
  const ask = page.getByRole('button', { name: 'Muse에 묻기' });
  await ask.click();
  const panel = page.getByRole('region', { name: '공고 검토' });
  await panel.getByText('정기 검토', { exact: true }).click();
  await expect(panel.getByLabel(/예약 문구/)).toHaveValue(/list_job_review_requests/);
  const add = panel.getByRole('button', { name: '정기 검토에 추가' });
  await add.click();
  await panel.getByRole('button', { name: '요청 취소' }).click();
  await expect(panel.getByText('정기 검토 대기')).toBeHidden();
  await panel.getByLabel('Muse에 물어볼 내용').fill('어떤 프로젝트를 강조할까?');
  await add.click();
  await expect(panel.getByText('정기 검토 대기')).toBeVisible();
  await ask.click();
  await page.reload();
  await expect(panel.getByText('어떤 프로젝트를 강조할까?')).toBeVisible();
  const auth = await request.post('/api/mcp/keys', { data: { name: '검토용 연결', write: true } });
  await expect(auth).toBeOK();
  const { key } = await auth.json();
  const client = new Client({ name: 'dym-review', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', page.url()), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  try {
    const result = await client.callTool({ name: 'analyze_job', arguments: { jobId: id } });
    const { reviewRequest, reviewRevision } = JSON.parse((result.content as { text: string }[])[0].text);
    expect(reviewRequest.question).toBe('어떤 프로젝트를 강조할까?');
    const saved = await client.callTool({
      name: 'save_job_review',
      arguments: {
        jobId: id,
        reviewRevision,
        decision: 'check',
        reason: '배포 경험이 있습니다.',
        concern: '온콜 범위 확인',
        nextStep: '배포 개선 사례를 추가하세요.',
      },
    });
    expect(saved.isError).toBeFalsy();
  } finally {
    await client.close();
  }
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await panel.locator('summary').filter({ hasText: '확인 필요' }).click();
  await expect(panel).toContainText('배포 개선 사례를 추가하세요.');
  await expect(panel.getByText('정기 검토 대기')).toBeHidden();
  await expect(page.getByRole('button', { name: '지원', exact: true })).toBeVisible();
  await app.expectAccessible();
});
