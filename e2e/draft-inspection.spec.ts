import { test, expect } from './fixtures';
import { extractText } from 'unpdf';
import { readFileSync } from 'node:fs';

test('공고 초안에서 검토 의견을 찾아 수정하고 프로젝트 제목을 임시 저장, PDF와 문서에 반영한다', async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 830 });
  await expect(
    await page.request.post('/api/career/items', {
      data: { categoryId: 'projects', name: '가상 검색 서비스', detail: '상품 검색 API에 캐시를 적용했습니다.', comment: '' },
    }),
  ).toBeOK();
  const job = await (
    await page.request.post('/api/jobs', { data: { company: '가상 기업', title: '서버 개발', description: '주요 업무\n상품 검색 API 개발' } })
  ).json();
  await page.goto(`/#/jobs/${job.id}`);
  const panel = page.getByRole('region', { name: '지원 서류', exact: true });
  const action = (name: string) => panel.getByRole('button', { name, exact: true }).click();
  await action('서류 준비');
  await action('초안 만들기');
  const title = panel.getByLabel('프로젝트 제목', { exact: true }).first();
  await title.fill('상품 검색 API 개선');
  const body = panel.getByLabel('상품 검색 API 개선 문장 1', { exact: true });
  await body.fill('상품 검색 API에 캐시를 적용해 응답 시간을 16초 줄였습니다.');
  await action('본문 검토');
  const review = panel.getByRole('region', { name: '서류 내용 검토' });
  await review.locator('summary').filter({ hasText: '현업 담당자' }).click();
  const issue = review.getByRole('listitem').filter({ hasText: '16초의 출처' });
  await issue.getByRole('button').click();
  await expect(body).toBeFocused();
  await body.fill('상품 검색 API에 캐시를 적용했습니다.');
  await expect(review).toHaveCount(0);
  await action('임시 저장 후 닫기');
  await action('이어서 작성');
  await expect(title).toHaveValue('상품 검색 API 개선');
  await action('PDF 분량 확인');
  const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('link', { name: '초안 PDF 받기' }).click()]);
  const text = await extractText(new Uint8Array(readFileSync(await download.path())));
  expect(text.text.join('').replace(/\s/g, '')).toContain('상품검색API개선');
  expect(text.text.join('')).not.toContain('16초');
  await expect.poll(() => app.dialog.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThan(2);
  await action('새 문서 1건 저장');
  await expect(panel.getByRole('button', { name: '제출 전 검사' })).toBeVisible();
  const detail = await (await page.request.get(`/api/jobs/${job.id}`)).json();
  const saved = await (await page.request.get(`/api/resumes/${detail.documents[0].id}`)).json();
  expect(saved.data.sections.flatMap((s: { entries: object[] }) => s.entries)).toContainEqual(expect.objectContaining({ title: '상품 검색 API 개선' }));
});

test('내 기록으로 만든 초안을 다시 열어도 모델을 골라 검토하고, 모델 변경 시 이전 의견을 지운다', async ({ app, page }) => {
  await page.setViewportSize({ width: 390, height: 830 });
  await expect(
    await page.request.post('/api/career/items', {
      data: { categoryId: 'projects', name: '가상 알림 서비스', detail: '배포 알림을 자동화했습니다.', comment: '' },
    }),
  ).toBeOK();
  const job = await (
    await page.request.post('/api/jobs', {
      data: { company: '가상 기업', title: '서버 개발', description: '배포 자동화' },
    })
  ).json();
  await app.open(`#/jobs/${job.id}`);
  const panel = page.getByRole('region', { name: '지원 서류', exact: true });
  const action = (name: string) => panel.getByRole('button', { name, exact: true }).click();
  await action('서류 준비');
  await action('초안 만들기');
  const choose = panel.getByText('AI 검토 모델 선택', { exact: true });
  await expect(choose).toBeVisible();
  const title = panel.getByLabel('프로젝트 제목', { exact: true }).first();
  await title.fill('배포 알림 자동화');
  await action('임시 저장 후 닫기');
  await action('이어서 작성');
  await expect(panel.getByRole('button', { name: 'AI로 추가 검토' })).toHaveCount(0);
  await choose.click();
  const provider = panel.getByRole('combobox', { name: '검토용 AI' });
  const model = panel.getByRole('combobox', { name: '검토 모델' });
  await provider.selectOption('claude');
  await model.selectOption('haiku');
  await expect.poll(() => app.dialog.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThan(2);
  // 검토 결과가 도착한 후 모델 선택을 바꾸는 화면 동작을 확인한다.
  await page.route(`**/preparation/${job.id}/inspect`, async (route) => {
    const review = { source: 'draft', requiredCount: 0, findings: [] };
    await route.fulfill({ json: { review, ai: review } });
  });
  const [sent] = await Promise.all([page.waitForRequest((r) => r.url().endsWith('/inspect')), action('AI로 추가 검토')]);
  const payload = sent.postDataJSON();
  expect(payload).toMatchObject({ providerId: 'claude', model: 'haiku', kind: 'resume', revision: expect.any(String) });
  expect(Object.values(payload.edits)).toContain('배포 알림 자동화');
  const opinion = panel.getByRole('region', { name: 'AI 검토 의견' });
  await expect(opinion).toBeVisible();
  await model.selectOption('sonnet');
  await expect(opinion).toHaveCount(0);
  await provider.selectOption('');
  await expect(panel.getByRole('button', { name: 'AI로 추가 검토' })).toHaveCount(0);
  await expect(title).toHaveValue('배포 알림 자동화');
  await expect(panel.getByRole('button', { name: '임시 저장', exact: true })).toBeDisabled();
});

test('여러 문장의 같은 조언은 한 번만 보여 주고 각 수정 위치는 구분한다', async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 830 });
  for (const name of ['주문 검색', '상품 검색']) {
    await expect(
      await page.request.post('/api/career/items', { data: { categoryId: 'projects', name, detail: `${name} 기능을 개발했습니다.`, comment: '' } }),
    ).toBeOK();
  }
  const job = await (await page.request.post('/api/jobs', { data: { company: '가상 기업', title: '검색', description: '검색 기능 개발' } })).json();
  await app.open(`#/jobs/${job.id}`);
  const panel = page.getByRole('region', { name: '지원 서류', exact: true });
  for (const name of ['서류 준비', '초안 만들기', '본문 검토']) await panel.getByRole('button', { name, exact: true }).click();
  const review = panel.getByRole('region', { name: '서류 내용 검토' });
  const group = review.locator('summary').filter({ hasText: '현업 담당자' });
  await expect(group).toContainText('1건 · 2곳');
  await group.click();
  await expect(review.getByText(/실행한 작업은 보이지만/)).toHaveCount(1);
  const links = review.getByRole('button', { name: /수정 위치로 이동/ });
  await expect(links).toHaveCount(2);
  await links.nth(1).click();
  await expect(panel.getByRole('textbox', { name: /검색 문장 1/ }).nth(1)).toBeFocused();
  await expect.poll(() => app.dialog.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThan(2);
});
