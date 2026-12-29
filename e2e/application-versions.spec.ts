import { readFileSync } from 'node:fs';
import type { APIRequestContext, Page } from '@playwright/test';
import { type App, expect, test } from './fixtures';

const company = '예시상점';
const title = '주문 서비스 개발자';
const version = (page: Page, number: number) => page.getByRole('button', { name: `v${number}`, exact: true });

async function downloadPdf(page: Page) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /PDF 받기/ }).click()]);
  return readFileSync(await file.path());
}

async function setup(request: APIRequestContext) {
  const result = await request.post('/api/jobs', { data: { company, title, description: 'Kotlin 개발 경험', url: 'https://example.org/jobs/1234' } });
  await expect(result).toBeOK();
  const jobId: string = (await result.json()).id;
  const [resume] = await (await request.get('/api/resumes')).json();
  async function attach(id: string, primary: boolean) {
    await expect(await request.put(`/api/jobs/${jobId}/documents/${id}`, { data: { primary } })).toBeOK();
  }
  return { jobId, resume, attach };
}

async function apply(app: App, jobId: string) {
  const external: string[] = [];
  await app.page.context().route('https://example.org/**', (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  await app.open(`#/jobs/${jobId}`);
  await app.dialog.getByRole('button', { name: '지원', exact: true }).click();
  await app.dialog.getByRole('link', { name: '지원 공고 보기', exact: true }).click();
  await expect(app.page).toHaveURL(/#\/tracker\/[\w-]+$/);
  await expect(app.page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  expect(external).toEqual([]);
  return external;
}

test('지원 공고에서 이력서를 고치면 v1이 남고 목록에서 v2를 열어 비교할 수 있다', async ({ app, page, request }) => {
  const { jobId, resume, attach } = await setup(request);
  await attach(resume.id, true);
  await apply(app, jobId);

  const preview = page.getByRole('region', { name: '편집본 미리보기' });
  const original = (await (await request.get(`/api/resumes/${resume.id}`)).json()).data.basics.headline;
  const revised = '주문 및 정산 서비스를 개발했습니다.';
  await expect(version(page, 1)).toHaveAttribute('aria-pressed', 'true');
  await expect(preview).toContainText(original);
  await page.getByRole('link', { name: '이력서 편집', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#/resume/edit/${resume.id}`));
  const back = page.getByRole('button', { name: '지원 공고로 돌아가기' });
  await page.getByLabel(/한 줄 소개/).fill(revised);
  await back.click();
  await app.dialog.getByRole('button', { name: '취소' }).click();
  await page.getByRole('button', { name: '변경 사항 저장' }).click();
  await app.toast('변경 사항을 저장했습니다.');
  await back.click();
  await expect(preview).toContainText(revised);

  await app.nav('지원 공고');
  const row = page.getByRole('listitem').filter({ hasText: company });
  await expect(row).toContainText('v2');
  await app.expectAccessible();
  await row.getByRole('link', { name: /예시상점.*주문 서비스 개발자/ }).click();
  await expect(version(page, 2)).toHaveAttribute('aria-pressed', 'true');
  await expect(preview).toContainText(revised);
  await version(page, 1).click();
  await expect(version(page, 1)).toHaveAttribute('aria-pressed', 'true');
  await expect(preview).toContainText(original);
  await expect(preview).not.toContainText(revised);
  await version(page, 2).click();
  await page.getByRole('button', { name: '이전 버전과 비교' }).click();
  await expect(preview).toHaveCount(2);
  await expect(preview.filter({ hasText: original })).toHaveCount(1);
  await expect(preview.filter({ hasText: revised })).toHaveCount(1);
  await app.expectAccessible();

  await page.reload();
  await expect(preview).toContainText(revised);
  await expect(version(page, 3)).toHaveCount(0);
  await page.getByRole('link', { name: '지원 공고 목록' }).click();
  await expect(row).toHaveCount(1);
  expect(await (await request.get('/api/resumes')).json()).toHaveLength(1);
});

test('자기소개서만 있는 공고는 지원 후 처음 연결한 이력서가 v1이 된다', async ({ app, page, request }) => {
  const { jobId, resume, attach } = await setup(request);
  const documentType = '자기소개서';
  await expect(await request.post('/api/editor/document-types', { data: { name: documentType } })).toBeOK();
  const letter = await request.post('/api/editor/resumes', { data: { title: '지원 동기', documentType } });
  await expect(letter).toBeOK();
  await attach((await letter.json()).id, false);
  await apply(app, jobId);
  await expect(version(page, 1)).toHaveCount(0);
  await expect(page.getByRole('region', { name: '편집본 미리보기' })).toHaveCount(0);

  await attach(resume.id, false);
  await page.reload();
  await expect(version(page, 1)).toHaveAttribute('aria-pressed', 'true');
  await expect(version(page, 2)).toHaveCount(0);
  await expect(page.getByRole('region', { name: '편집본 미리보기' })).toContainText('Spring Boot');
});

test('제출용 PDF를 바꾸고 원본 이력서를 삭제해도 저장된 버전별 파일을 그대로 볼 수 있다', async ({ app, page, request }) => {
  const { jobId, resume, attach } = await setup(request);
  const upload = (pdf: Buffer) => request.put(`/api/resumes/${resume.id}/submission-pdf`, { data: { filename: 'resume.pdf', base64: pdf.toString('base64') } });
  await page.setContent('<p>Original submission</p>');
  const original = await page.pdf();
  await page.setContent('<p>Updated submission</p>');
  const revised = await page.pdf();
  await expect(await upload(original)).toBeOK();
  await attach(resume.id, true);
  await apply(app, jobId);
  const preview = page.getByRole('region', { name: '제출용 PDF 1쪽' });
  await expect(preview).toContainText('Original submission');
  await expect(await upload(revised)).toBeOK();
  await expect(await request.delete(`/api/editor/resumes/${resume.id}`)).toBeOK();
  await page.reload();

  for (const [number, text, bytes] of [
    [2, 'Updated submission', revised],
    [1, 'Original submission', original],
  ] as const) {
    await version(page, number).click();
    await expect(preview).toContainText(text);
    expect((await downloadPdf(page)).equals(bytes)).toBe(true);
  }
});

test('공고가 없는 과거 지원 기록은 보관함에서 직접 추가한 시점에만 버전이 생긴다', async ({ app, page, request }) => {
  const entry = await request.post('/api/jobs/applications', { data: { company, title, status: '서류 제출' } });
  await expect(entry).toBeOK();
  const [resume] = await (await request.get('/api/resumes')).json();
  const source = `/api/resumes/${resume.id}`;
  const { data } = await (await request.get(source)).json();
  const original = data.basics.headline;
  const revised = '주문 처리 속도를 개선했습니다.';
  const preview = page.getByRole('region', { name: '편집본 미리보기' });
  async function add() {
    await page.getByRole('button', { name: '보관함에서 추가' }).click();
    await app.dialog.getByRole('combobox', { name: '이력서' }).selectOption(resume.id);
    await app.dialog.getByRole('button', { name: '이력서 추가', exact: true }).click();
  }

  await app.open('#/tracker');
  await page.getByRole('link', { name: /예시상점.*주문 서비스 개발자/ }).click();
  await expect(page.getByRole('heading', { name: '아직 보관한 이력서가 없습니다' })).toBeVisible();
  await add();
  await expect(version(page, 1)).toHaveAttribute('aria-pressed', 'true');
  await expect(preview).toContainText(original);
  await expect(page.getByRole('link', { name: '이력서 편집' })).toHaveCount(0);

  data.basics.headline = revised;
  await expect(await request.put(source, { data: { title: resume.title, data } })).toBeOK();
  await page.reload();
  await expect(preview).toContainText(original);
  await expect(version(page, 2)).toHaveCount(0);
  await add();
  await expect(version(page, 2)).toHaveAttribute('aria-pressed', 'true');
  await expect(preview).toContainText(revised);
  await version(page, 1).click();
  await expect(preview).toContainText(original);
});

test('모바일에서 제출한 v1과 최신 v3를 구분하고 두 버전을 직접 골라 비교한다', async ({ app, page, request }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const { jobId, resume, attach } = await setup(request);
  const source = `/api/resumes/${resume.id}`;
  await page.setContent('<p>Submitted resume</p>');
  const original = await page.pdf();
  await expect(await request.put(`${source}/submission-pdf`, { data: { filename: 'original.pdf', base64: original.toString('base64') } })).toBeOK();
  await attach(resume.id, true);
  const external = await apply(app, jobId);
  const main = page.getByRole('main');
  const submitted = page.getByRole('region', { name: '제출용 PDF 1쪽' });
  await expect(submitted).toContainText('Submitted resume');
  await page.getByRole('button', { name: '제출본으로 표시', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '제출본 기록' });
  await dialog.getByLabel(/지원일/).fill('2025-09-16');
  await app.expectAccessible();
  await dialog.getByRole('button', { name: '기록 저장' }).click();
  await expect(main).toContainText('제출본 v1');
  await expect(main.getByText('서류 제출', { exact: true })).toBeVisible();
  await expect(main).toContainText('2025-09-16');

  const { data } = await (await request.get(source)).json();
  for (const headline of ['개발 도구를 만들었습니다.', '결제 서비스를 운영했습니다.']) {
    data.basics.headline = headline;
    await expect(await request.put(source, { data: { title: resume.title, data } })).toBeOK();
  }
  await page.reload();
  await expect(version(page, 3)).toHaveAttribute('aria-pressed', 'true');
  await expect(main).toContainText('제출본 v1');
  await page.getByRole('button', { name: '이전 버전과 비교' }).click();
  await page.getByRole('combobox', { name: '비교할 버전' }).selectOption('1');
  await expect(submitted).toHaveCount(2);
  await expect(submitted.first()).toContainText('Submitted resume');
  await expect(submitted.last()).toContainText(/결제\s*서비스를\s*운영했습니다/);
  await expect(main).not.toContainText('개발 도구를 만들었습니다.');
  await app.expectAccessible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole('button', { name: '비교 닫기' }).click();
  await version(page, 1).click();
  expect((await downloadPdf(page)).equals(original)).toBe(true);
  await page.getByRole('link', { name: '지원 공고 목록' }).click();
  const row = page.getByRole('listitem').filter({ hasText: company });
  await expect(row).toContainText('제출본 v1');
  await expect(row).toContainText('최신 v3');
  expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  expect(external).toEqual([]);
});

test('면접 단계에서 제출본을 정정하거나 표시를 해제해도 지원일과 이력서가 남는다', async ({ app, page, request }) => {
  const { jobId, resume, attach } = await setup(request);
  await attach(resume.id, true);
  const existing = { jobId, status: '1차 면접', appliedAt: '2025-02-20', nextStep: '면접 준비', note: '기술 질문' };
  const created = await request.post('/api/jobs/applications', { data: existing });
  await expect(created).toBeOK();
  const { id } = await created.json();
  const source = `/api/resumes/${resume.id}`;
  const { data } = await (await request.get(source)).json();
  data.basics.headline = '결제 시스템을 개선했습니다.';
  await expect(await request.put(source, { data: { title: resume.title, data } })).toBeOK();
  await app.open(`#/tracker/${id}`);
  await expect(version(page, 2)).toHaveAttribute('aria-pressed', 'true');
  const preview = page.getByRole('region', { name: '편집본 미리보기' });
  const pdf = page.getByRole('region', { name: '제출용 PDF 1쪽' });
  await expect(preview).toContainText(data.basics.headline);
  const downloaded = await downloadPdf(page);
  expect(downloaded.subarray(0, 5).toString()).toBe('%PDF-');
  const mark = page.getByRole('button', { name: '제출본으로 표시', exact: true });
  const clear = page.getByRole('button', { name: '제출본 표시 해제', exact: true });
  for (const n of [1, 2]) {
    await version(page, n).click();
    await mark.click();
    await expect(app.dialog.getByLabel(/지원일/)).toHaveValue(existing.appliedAt);
    await app.dialog.getByRole('button', { name: '기록 저장' }).click();
    await expect(clear).toBeVisible();
    await expect(page.getByRole('main')).toContainText(`제출본 v${n}`);
    expect(await (await request.get(`/api/jobs/applications/${id}`)).json()).toMatchObject({ ...existing, submittedVersion: n });
  }
  await page.reload();
  await expect(clear).toBeVisible();
  await expect(pdf).toContainText(/결제\s*시스템을\s*개선했습니다/);
  await expect(preview).toHaveCount(0);
  expect((await downloadPdf(page)).equals(downloaded)).toBe(true);
  await clear.click();
  await app.dialog.getByRole('button', { name: '취소' }).click();
  await expect(clear).toBeVisible();
  await clear.click();
  await app.dialog.getByRole('button', { name: '표시 해제', exact: true }).click();
  await expect(mark).toBeVisible();
  await page.reload();
  await expect(version(page, 2)).toHaveAttribute('aria-pressed', 'true');
  await expect(preview).toContainText(data.basics.headline);
  await expect(pdf).toHaveCount(0);
  await expect(page.getByRole('main')).not.toContainText('제출본 v');
  await expect(page.getByText('1차 면접', { exact: true })).toBeVisible();
  const saved = await (await request.get(`/api/jobs/applications/${id}`)).json();
  expect(saved).toMatchObject({ ...existing, submittedVersion: null });
  expect(saved.versions).toHaveLength(2);
});
