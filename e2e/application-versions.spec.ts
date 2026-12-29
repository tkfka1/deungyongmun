import { readFileSync } from 'node:fs';
import type { APIRequestContext, Page } from '@playwright/test';
import { type App, expect, test } from './fixtures';

const company = '예시상점';
const title = '주문 서비스 개발자';
const version = (page: Page, number: number) => page.getByRole('button', { name: `v${number}`, exact: true });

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
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /PDF 받기/ }).click()]);
    expect(readFileSync(await file.path()).equals(bytes)).toBe(true);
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
