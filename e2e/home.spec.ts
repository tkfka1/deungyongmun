import type { APIRequestContext, Page } from '@playwright/test';
import { type App, expect, test } from './fixtures';

const project = {
  categoryId: 'projects',
  name: '가상 상점 주문 동기화',
  detail: 'Kotlin으로 주문을 처리하고 Redis로 중복 요청을 차단했습니다.',
  comment: '면접에서 설명할 내부 검토 메모',
};
const title = '서비스 개발자';
const description = 'Kotlin 개발 경험\nPython 개발 경험';

async function jobOperation(page: Page, name: string) {
  await page.getByRole('button', { name: '공고 관리' }).click();
  const action = page.getByRole('menuitem', { name, exact: true });
  await expect(action).toBeVisible();
  return action;
}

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
  await expect(app.dialog.getByRole('heading', { name: company, level: 2 })).toBeVisible();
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
  await posting.hover();
  await expect(posting.getByText('이력서 보기')).toBeVisible();
  await expect(posting.getByText('서류 1개')).toBeVisible();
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
  await expect(posting).toContainText('50% 일치');
  await expect(posting).not.toContainText(/서류 없음|이력서 준비|지원 가능성 있음|Kotlin|Python/);
  await expect(posting.locator('.dym-job-doc-state')).toHaveCount(0);
  const feature = page.getByRole('region', { name: '추천 공고' });
  const facts = feature.locator('#job-comparison-info');
  await expect(facts).toBeHidden();
  await feature.getByRole('button', { name: /50% 일치/ }).click();
  await expect(facts).toBeVisible();
  await expect(facts).toContainText('지원 가능성 있음');
  await expect(facts.getByText('일치', { exact: true }).locator('..')).toContainText('Kotlin');
  await expect(facts.getByText('확인', { exact: true }).locator('..')).toContainText('Python');
  await facts.getByRole('button', { name: '비교 닫기' }).click();
  await expect(facts).toBeHidden();
  await posting.focus();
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
  const calls: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/insights')) calls.push(new URL(req.url()).pathname);
  });
  await app.open('#/home');
  const list = page.getByRole('list', { name: '공고 목록' });
  const row = (company: string) => list.getByRole('listitem').filter({ hasText: company });
  await expect(list.getByText('50% 일치')).toHaveCount(3);
  await row(companies[0]).hover();
  await expect(row(companies[0]).getByRole('button', { name: /AI 분석$/ })).toHaveAttribute('title', /기본 비교/);
  expect(calls).toEqual([]);
  const chooseModel = async () => {
    await expect(app.dialog.getByLabel('분석용 AI')).toHaveValue('claude');
    await app.dialog.getByLabel('분석 모델').selectOption('sonnet');
  };
  await row(companies[0])
    .getByRole('button', { name: /AI 분석$/ })
    .click();
  await chooseModel();
  expect(calls).toEqual([]);
  await app.dialog.getByRole('button', { name: '1건 분석하기' }).click();
  await expect(app.dialog.getByRole('status')).toContainText('분석 중');
  await expect(row(companies[0])).toContainText('100% 일치');
  await row(companies[0]).hover();
  await expect(row(companies[0]).getByRole('button', { name: /AI 재분석/ })).toHaveAttribute('title', /Claude Code.*claude-sonnet-example/);
  await expect(row(companies[0]).getByRole('button', { name: /AI 재분석/ })).toBeVisible();
  const paths = ids.map((id) => `/api/jobs/${id}/insights`);
  await page.route(`**${paths[1]}`, (route) => route.fulfill({ status: 409, json: { error: '공고가 변경됐습니다.' } }), { times: 1 });
  await (await jobOperation(page, 'AI 분석 2건')).click();
  await chooseModel();
  await app.dialog.getByRole('button', { name: '2건 분석하기' }).click();
  await expect(app.dialog.getByRole('alert')).toContainText('1건을 분석하지 못했습니다.');
  await expect(app.dialog.getByRole('alert')).toContainText('공고가 변경됐습니다.');
  const partial = await (await request.get('/api/jobs/insights')).json();
  expect(partial).toContainEqual(expect.objectContaining({ jobId: ids[1], source: 'local', score: 50 }));
  expect(partial).toContainEqual(expect.objectContaining({ jobId: ids[2], source: 'ai', score: 100, model: 'sonnet', reportedModel: 'claude-sonnet-example' }));
  await app.dialog.getByRole('button', { name: '1건 분석하기' }).click();
  await expect(app.dialog).toHaveCount(0);
  expect(calls.sort()).toEqual([...paths, paths[1]].sort());
  await page.reload();
  await expect(list.getByText('100% 일치')).toHaveCount(3);
  await expect(list.getByRole('button', { name: /재분석/ })).toHaveCount(3);
  await expect(list.getByTitle(/Claude Code.*claude-sonnet-example/)).toHaveCount(3);
  await expect(list).not.toContainText('claude-sonnet-example');
  // 새 경력을 반영할 때 기존 AI 결과로 오해하지 않도록 비교 출처도 바뀐다.
  await expect(await request.post('/api/career/items', { data: { categoryId: 'skills', name: 'Python', detail: '', comment: '' } })).toBeOK();
  await (await jobOperation(page, '다시 비교')).click();
  await expect(list.getByRole('button', { name: /AI 분석$/ })).toHaveCount(3);
  await expect(list.getByTitle(/claude-sonnet-example/)).toHaveCount(0);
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
  const filters = page.getByRole('button', { name: '필터', exact: true });
  await filters.click();
  await page.getByRole('button', { name: '일치율순' }).click();
  const list = page.getByRole('list', { name: '공고 목록' });
  const links = list.getByRole('link');
  await expect(links.first()).toContainText('가상문구점');
  await expect(links.first()).not.toContainText(/% 일치/);
  await expect(links.first()).toContainText('접수 기한 지남');
  // 마감된 공고는 일치율이 높아도 추천에서 제외한다.
  const feature = page.getByRole('region', { name: '추천 공고' });
  await expect(feature).toContainText('가상마트');
  await expect(links.first()).not.toContainText('지원 가능성 있음');
  await expect(links.nth(1)).toContainText('50% 일치');
  await expect(links.last()).toContainText('가상업체');
  await expect(links.last()).not.toContainText(/비교 자료 부족|% 일치/);
  await expect(list.getByRole('button', { name: /가상업체.*분석/ })).toHaveCount(0);
  await jobOperation(page, 'AI 분석 2건');
  await page.keyboard.press('Escape');
  await links.first().click();
  await expect(app.dialog.getByText('공고상 마감일 2001.06.12')).toBeVisible();
  await expect(app.dialog.getByText('100% 일치', { exact: true })).toBeVisible();
  await app.dialog.locator('.dym-insight-criteria summary').click();
  await expect(app.dialog.locator('.dym-insight-criteria')).toContainText('Kotlin');
  await app.dialog.getByRole('button', { name: '공고 닫기' }).click();
  await page.getByRole('searchbox', { name: '검색' }).fill('가상마트');
  await expect(links).toHaveCount(1);
  await jobOperation(page, 'AI 분석 1건');
  await page.keyboard.press('Escape');
  await expect(feature).toHaveCount(0);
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
  await (await jobOperation(page, 'AI 분석 3건')).click();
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
  const list = page.getByRole('list', { name: '공고 목록' });
  await expect(list.getByRole('button', { name: /AI 재분석/ })).toHaveCount(3);
  await expect(list.getByTitle(/Claude Code.*sonnet/i)).toHaveCount(3);
  await app.expectAccessible();
});

test('홈에서 추천 공고를 바꾸고 가로 목록을 넘기거나 저장한 공고를 다시 연다', async ({ app, page, request }) => {
  await addProject(request);
  const ids: string[] = [];
  for (let i = 0; i < 9; i++) {
    const job = await request.post('/api/jobs', { data: { company: `예시상점 ${i}`, title, description } });
    await expect(job).toBeOK();
    ids.push((await job.json()).id);
  }
  for (const id of ids.slice(0, 2)) await expect(await request.patch(`/api/jobs/${id}`, { data: { status: 'saved' } })).toBeOK();
  await app.open('#/home');
  const list = page.getByRole('list', { name: '공고 목록' });
  await expect(list.getByText('50% 일치')).toHaveCount(9);
  const feature = page.getByRole('region', { name: '추천 공고' });
  const featuredJob = feature.getByRole('link', { name: /공고 보기/ });
  await expect(featuredJob).toBeInViewport();
  const initial = await featuredJob.getAttribute('href');
  expect(initial).toMatch(/^#\/jobs\/[\w-]+$/);
  await feature.getByRole('button', { name: '다음 추천 공고' }).click();
  await expect(featuredJob).not.toHaveAttribute('href', initial!);
  await feature.getByRole('button', { name: '이전 추천 공고' }).click();
  await expect(featuredJob).toHaveAttribute('href', initial!);
  await featuredJob.click();
  await expect(app.dialog).toBeVisible();
  expect(new URL(page.url()).hash).toBe(initial);
  await app.dialog.getByRole('button', { name: '공고 닫기' }).click();

  const cards = list.getByRole('link');
  await expect(cards).toHaveCount(9);
  await expect(cards.last()).not.toBeInViewport();
  await list.hover();
  await page.getByRole('button', { name: '전체 공고 더 보기' }).click();
  await expect.poll(() => list.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  await expect(cards.first()).not.toBeInViewport();
  const saved = page.getByRole('region', { name: '저장한 공고' });
  await expect(saved.getByRole('link')).toHaveCount(2);
  await app.expectAccessible();
  await saved.getByRole('link', { name: /예시상점 0/ }).click();
  await expect(app.dialog).toBeVisible();
  expect(new URL(page.url()).hash).toBe(`#/jobs/${ids[0]}`);
});

test('과거 AI 분석에 모델명이 없으면 제공자와 기록 상태만 보여 주며 다시 요청하지 않는다', async ({ app, page, request }) => {
  await addProject(request);
  await expect(await request.post('/api/jobs', { data: { company: '가상서점', title, description } })).toBeOK();
  const [insight] = await (await request.get('/api/jobs/insights')).json();
  const saved = { ...insight, source: 'ai', providerId: 'claude', model: null, analyzedAt: '2025-04-02T01:00:00.000Z' };
  await page.route('**/api/jobs/insights', (route) => route.fulfill({ json: [saved] }));
  const requests: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/insights')) requests.push(req.url());
  });
  await app.open('#/home');
  const list = page.getByRole('list', { name: '공고 목록' });
  await list.getByRole('link').focus();
  const analyze = list.getByRole('button', { name: /AI 재분석/ });
  await expect(analyze).toHaveAttribute('title', /Claude Code.*기본 모델/);
  await expect(list).not.toContainText(/Claude Code|기본 모델/);
  const note = page.locator('#job-comparison-info');
  await expect(note).toBeHidden();
  await page.getByRole('button', { name: /저장된 AI 분석.*Claude Code/ }).click();
  await expect(note).toBeVisible();
  await expect(note).toContainText('세부 모델명 미기록');
  await expect(note).not.toContainText(/홈을 열 때|합격 확률/);
  await app.expectAccessible();
  await page.keyboard.press('Escape');
  await expect(note).toBeHidden();
  await expect(analyze).not.toHaveAttribute('title', /sonnet|haiku|opus/i);
  await list.getByRole('link').hover();
  await analyze.click();
  await expect(app.dialog).toContainText('세부 모델명 미기록');
  await app.dialog.getByRole('button', { name: '취소', exact: true }).click();
  expect(requests).toEqual([]);
});

test('에이전트 모드의 홈에서는 비교 설명과 관리 메뉴를 접고 키보드로 Muse 분석 요청을 연다', async ({ app, page, request }) => {
  await app.useAgentMode();
  await addProject(request);
  const result = await request.post('/api/jobs', { data: { company: '가상서점', title, description } });
  await expect(result).toBeOK();
  const { id } = await result.json();
  const sent: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/insights')) sent.push(req.url());
  });
  await app.open('#/jobs');
  const list = page.getByRole('list', { name: '공고 목록' });
  await expect(list.getByRole('link')).toContainText('50% 일치');
  await expect(page.getByRole('menu', { name: '공고 관리' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: '상태로 거르기' })).toHaveCount(0);
  await expect(page.getByText(/서버에서 자동|합격 확률|요건 분류를 저장한 뒤/)).toHaveCount(0);
  await expect(list).not.toContainText(/지원 가능성 있음|기본 비교|서류 없음/);
  await list.getByRole('link').focus();
  await page.keyboard.press('Tab');
  await expect(list.getByRole('button', { name: /Muse 분석$/ })).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: '공고 1건 분석 요청' });
  await expect(dialog.getByLabel('에이전트에 보낼 요청')).toHaveValue(new RegExp(id));
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await (await jobOperation(page, 'Muse 분석 요청 1건')).click();
  await expect(dialog.getByLabel('에이전트에 보낼 요청')).toHaveValue(/save_job_analysis/);
  expect(sent).toEqual([]);
});
