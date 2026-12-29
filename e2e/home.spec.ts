import type { APIRequestContext } from '@playwright/test';
import { type App, expect, test } from './fixtures';

const project = {
  categoryId: 'projects',
  name: '가상 상점 주문 동기화',
  detail: 'Kotlin으로 주문을 처리하고 Redis로 중복 요청을 차단했습니다.',
  comment: '면접에서 설명할 내부 검토 메모',
};
const title = '서비스 개발자';
const description = 'Kotlin 개발 경험\nPython 개발 경험';

async function addProject(request: APIRequestContext) {
  await expect(await request.post('/api/career/items', { data: project })).toBeOK();
}

async function saveJob(app: App, company: string, automatic = true) {
  await app.page.getByRole('button', { name: '공고 추가', exact: true }).click();
  await app.dialog.getByRole('button', { name: '직접 입력' }).click();
  await app.dialog.getByLabel('회사명').fill(company);
  await app.dialog.getByLabel('공고명').fill(title);
  await app.dialog.getByLabel('공고 본문').fill(description);
  const option = app.dialog.getByRole('checkbox', { name: /맞춤 이력서/ });
  await expect(option).toBeChecked();
  if (!automatic) await option.uncheck();
  await app.dialog.getByRole('button', { name: '공고 저장', exact: true }).click();
  await expect(app.dialog.getByRole('heading', { name: company })).toBeVisible();
}

test('공고를 저장할 때 포트폴리오로 만든 이력서 한 건을 바로 보여 주고 다시 열어도 유지한다', async ({ app, page, request }) => {
  await addProject(request);
  await app.open('#/home');
  const before = await (await request.get('/api/resumes')).json();
  await saveJob(app, '가상상점');
  const preview = app.dialog.getByRole('region', { name: '편집본 미리보기' });
  await expect(preview).toContainText(project.name);
  await expect(preview).toContainText(project.detail);
  await expect(preview).not.toContainText(project.comment);
  const pdf = app.dialog.getByRole('region', { name: '맞춤 이력서', exact: true }).getByRole('link', { name: 'PDF 받기' });
  const link = await pdf.getAttribute('href');
  expect(link).toMatch(/^\/api\/resumes\/[\w-]+\/pdf$/);
  await app.dialog.getByRole('button', { name: '공고 닫기' }).click();
  const posting = page.getByRole('list', { name: '공고 목록' }).getByRole('link', { name: /가상상점/ });
  await expect(posting).toContainText('이력서 보기');
  await expect(posting).toContainText('서류 1개');
  await posting.click();
  await expect(preview).toContainText(project.detail);
  await page.reload();
  await expect(pdf).toHaveAttribute('href', link!);
  await expect(preview).toContainText(project.name);
  expect(await (await request.get('/api/resumes')).json()).toHaveLength(before.length + 1);
});

test('좁은 화면에서 이력서 생성을 끄고 공고만 저장해도 일치율을 확인할 수 있다', async ({ app, page, request }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await addProject(request);
  await app.open('#/home');
  const before = await (await request.get('/api/resumes')).json();
  await saveJob(app, '가상서점', false);
  await expect(app.dialog.getByRole('button', { name: '맞춤 이력서 만들기' })).toBeVisible();
  await app.dialog.getByRole('button', { name: '공고 닫기' }).click();
  const posting = page.getByRole('list', { name: '공고 목록' }).getByRole('link', { name: /가상서점/ });
  await expect(posting).toContainText('서류 없음');
  await expect(posting).toContainText('50% 일치');
  await expect(posting).toContainText('지원 가능성 있음');
  await expect(posting).toContainText('Kotlin');
  await expect(posting).toContainText('Python');
  await app.expectAccessible();
  await page.getByRole('button', { name: /가상서점.*AI 분석$/ }).click();
  await app.dialog.getByRole('button', { name: '1건 분석하기' }).hover();
  await app.expectAccessible();
  await app.dialog.getByRole('button', { name: '취소', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(await (await request.get('/api/resumes')).json()).toEqual(before);
});

test('AI 분석은 선택한 모델을 사용하고, 한꺼번에 분석할 때 실패한 공고만 다시 시도한다', async ({ app, page, request }) => {
  await addProject(request);
  const companies = ['가상상점', '가상서점', '가상마켓'];
  const ids: string[] = [];
  for (const company of companies) {
    const job = await request.post('/api/jobs', { data: { company, title, description } });
    await expect(job).toBeOK();
    ids.push((await job.json()).id);
  }
  await app.open('#/home');
  const list = page.getByRole('list', { name: '공고 목록' });
  const row = (company: string) => list.getByRole('listitem').filter({ hasText: company });
  await expect(list.getByText('50% 일치')).toHaveCount(3);
  const calls: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/insights')) calls.push(new URL(req.url()).pathname);
  });
  const chooseModel = async () => {
    await expect(app.dialog.getByLabel('분석용 AI')).toHaveValue('claude');
    await app.dialog.getByLabel('분석 모델').selectOption('sonnet');
  };
  await row(companies[0])
    .getByRole('button', { name: /AI 분석$/ })
    .click();
  await chooseModel();
  await app.dialog.getByRole('button', { name: '1건 분석하기' }).click();
  await expect(app.dialog.getByRole('status')).toContainText('분석 중');
  await expect(row(companies[0])).toContainText('100% 일치');
  await expect(row(companies[0]).getByRole('button', { name: /재분석/ })).toHaveAttribute('title', /sonnet/);
  const paths = ids.map((id) => `/api/jobs/${id}/insights`);
  await page.route(`**${paths[1]}`, (route) => route.fulfill({ status: 409, json: { error: '공고가 변경됐습니다.' } }), { times: 1 });
  await page.getByRole('button', { name: 'AI 분석 2건' }).click();
  await chooseModel();
  await app.dialog.getByRole('button', { name: '2건 분석하기' }).click();
  await expect(app.dialog.getByRole('alert')).toContainText('1건을 분석하지 못했습니다.');
  await expect(app.dialog.getByRole('alert')).toContainText('공고가 변경됐습니다.');
  const partial = await (await request.get('/api/jobs/insights')).json();
  expect(partial).toContainEqual(expect.objectContaining({ jobId: ids[1], source: 'local', score: 50 }));
  expect(partial).toContainEqual(expect.objectContaining({ jobId: ids[2], source: 'ai', score: 100, model: 'sonnet' }));
  await app.dialog.getByRole('button', { name: '1건 분석하기' }).click();
  await expect(app.dialog).toHaveCount(0);
  expect(calls.sort()).toEqual([...paths, paths[1]].sort());
  await page.reload();
  await expect(list.getByText('100% 일치')).toHaveCount(3);
  await expect(list.getByRole('button', { name: /재분석/ })).toHaveCount(3);
  // 새 경력을 반영할 때 기존 AI 결과로 오해하지 않도록 비교 출처도 바뀐다.
  await expect(await request.post('/api/career/items', { data: { categoryId: 'skills', name: 'Python', detail: '', comment: '' } })).toBeOK();
  await page.getByRole('button', { name: '다시 비교' }).click();
  await expect(list.getByRole('button', { name: /AI 분석$/ })).toHaveCount(3);
  await expect(list.getByText('100% 일치')).toHaveCount(3);
  expect(calls).toHaveLength(4);
});

test('공고를 일치율순으로 정렬하고 기한이 지난 공고는 지원 가능 표시와 구분한다', async ({ app, page, request }) => {
  await addProject(request);
  for (const [company, body] of [
    ['가상문구점', 'Kotlin 개발 경험\n접수 기한은 2001년 6월 12일까지입니다.'],
    ['가상마트', description],
    ['가상업체', '상시 모집'],
  ]) {
    await expect(await request.post('/api/jobs', { data: { company, title, description: body } })).toBeOK();
  }
  await app.open('#/home');
  await page.getByRole('button', { name: '일치율순' }).click();
  const list = page.getByRole('list', { name: '공고 목록' });
  const links = list.getByRole('link');
  await expect(links.first()).toContainText('100% 일치');
  await expect(links.first()).toContainText('접수 기한 지남');
  await expect(links.first()).not.toContainText('지원 가능성 있음');
  await expect(links.nth(1)).toContainText('50% 일치');
  await expect(links.last()).toContainText('비교 자료 부족');
  await expect(page.getByRole('button', { name: 'AI 분석 2건' })).toBeVisible();
  await expect(list.getByRole('button', { name: /가상업체.*분석/ })).toBeDisabled();
  await links.first().click();
  await expect(app.dialog.getByText('공고상 마감일 2001.06.12')).toBeVisible();
  await app.dialog.locator('.dym-insight-criteria summary').click();
  await expect(app.dialog.locator('.dym-insight-criteria')).toContainText('Kotlin');
  await app.dialog.getByRole('button', { name: '공고 닫기' }).click();
  await page.getByRole('searchbox', { name: '검색' }).fill('가상마트');
  await expect(links).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'AI 분석 1건' })).toBeVisible();
  await links.first().click();
  await page.goBack();
  await expect(app.dialog).toHaveCount(0);
  await expect(links).toHaveCount(1);
  await expect(links.first()).toContainText('가상마트');
});

test('사용 한도에 도달하면 일괄 요청을 멈추고 완료한 공고를 제외한 건만 재시도한다', async ({ app, page, request }) => {
  await addProject(request);
  for (const company of ['가상점포', '가상상점', '가상가게']) {
    await expect(await request.post('/api/jobs', { data: { company, title, description } })).toBeOK();
  }
  await app.open('#/home');
  await page.getByRole('button', { name: 'AI 분석 3건' }).click();
  await app.dialog.getByLabel('분석 모델').selectOption('sonnet');
  // 한도 초과 응답 이후의 실제 네트워크 호출 수까지 확인한다.
  await page.evaluate(() => {
    const send = window.fetch;
    let n = 0;
    window.fetch = async (url, options) => {
      if (options?.method === 'POST' && String(url).endsWith('/insights') && ++n === 2)
        return Response.json({ error: '선택한 AI의 사용 한도에 도달했습니다.' }, { status: 429 });
      return send(url, options);
    };
  });
  const paths: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/insights')) paths.push(req.url());
  });
  await app.dialog.getByRole('button', { name: '3건 분석하기' }).click();
  await expect(app.dialog.getByRole('alert')).toContainText('사용 한도');
  await expect(app.dialog.getByRole('alert')).toContainText('남은 공고 2건');
  expect(paths).toHaveLength(1);
  await app.dialog.getByRole('button', { name: '2건 분석하기' }).click();
  await expect(app.dialog).toHaveCount(0);
  expect(paths).toHaveLength(3);
  expect(new Set(paths).size).toBe(3);
  await expect(page.getByText('AI 분석 완료', { exact: true })).toHaveCount(3);
  await app.expectAccessible();
});
