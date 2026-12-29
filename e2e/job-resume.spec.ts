import { readFileSync } from 'node:fs';
import type { APIRequestContext } from '@playwright/test';
import { expect, test } from './fixtures';

async function addJob(request: APIRequestContext) {
  const result = await request.post('/api/jobs', { data: { company: '예시상점', title: '서비스 개발자', description: '주문 서비스 개발' } });
  await expect(result).toBeOK();
  return (await result.json()).id as string;
}

test('공고를 열면 연결한 편집본을 보여 주고 문서를 추가로 만들지 않는다', async ({ app, page, request }) => {
  const job = await addJob(request);
  const before = await (await request.get('/api/resumes')).json();
  const [resume] = before;
  const panel = page.getByRole('region', { name: '맞춤 이력서', exact: true });
  await app.open(`#/jobs/${job}`);
  await expect(panel.getByRole('button', { name: '맞춤 이력서 만들기' })).toBeVisible();
  await expect(panel.getByRole('link', { name: 'PDF 받기' })).toHaveCount(0);
  await expect(await request.put(`/api/jobs/${job}/documents/${resume.id}`, { data: { primary: false } })).toBeOK();
  await page.reload();
  await expect(panel.getByRole('region', { name: '편집본 미리보기' })).toContainText('Spring Boot');
  await expect(panel.getByRole('link', { name: 'PDF 받기' })).toHaveAttribute('href', `/api/resumes/${resume.id}/pdf`);
  await app.expectAccessible();
  await panel.getByRole('button', { name: '이력서 다듬기' }).click();
  await expect(page).toHaveURL(new RegExp(`#/resume/${resume.id}\\?job=${job}$`));
  expect(await (await request.get('/api/resumes')).json()).toEqual(before);
});

test('모바일에서 제출 PDF의 실제 페이지를 열고 텍스트를 읽은 뒤 같은 파일을 내려받는다', async ({ app, page, request }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const job = await addJob(request);
  const [resume] = await (await request.get('/api/resumes')).json();
  await page.setContent('<p style="break-after:page">Sample submission first</p><p>Sample submission second</p>');
  const pdf = await page.pdf();
  await expect(await request.put(`/api/resumes/${resume.id}/submission-pdf`, { data: { filename: 'sample.pdf', base64: pdf.toString('base64') } })).toBeOK();
  await expect(await request.put(`/api/jobs/${job}/documents/${resume.id}`, { data: { primary: true } })).toBeOK();
  await app.open(`#/jobs/${job}`);
  const panel = page.getByRole('region', { name: '맞춤 이력서', exact: true });
  await expect(panel.getByRole('img', { name: '제출용 이력서 1쪽' })).toBeVisible();
  await expect(panel.getByText('Spring Boot', { exact: false })).toHaveCount(0);
  await panel.getByRole('button', { name: '텍스트로 읽기' }).click();
  await expect(panel.getByText('Sample submission first')).toBeVisible();
  await panel.getByRole('button', { name: '다음 쪽' }).click();
  await expect(panel.getByText('Sample submission second')).toBeVisible();
  await panel.getByRole('button', { name: 'PDF 보기' }).click();
  await expect(panel.getByRole('img', { name: '제출용 이력서 2쪽' })).toBeVisible();
  await app.expectAccessible();
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('link', { name: 'PDF 받기' }).click()]);
  expect(readFileSync(await download.path()).equals(pdf)).toBe(true);
});
