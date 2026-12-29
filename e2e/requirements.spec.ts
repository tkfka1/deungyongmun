import { expect, test } from './fixtures';

test('공고 요건에서 이력서 근거를 확인하고 AI 분류가 실패해도 기본 결과를 유지한다', async ({ app, page }) => {
  await app.addGeneralResume();
  await app.open('#/jobs');
  await page.getByRole('button', { name: '공고 추가', exact: true }).click();
  await app.dialog.getByRole('button', { name: '직접 입력' }).click();
  await app.dialog.getByLabel('회사명').fill('가상기업');
  await app.dialog.getByLabel('공고명').fill('소프트웨어 엔지니어');
  await app.dialog.getByLabel('본문').fill('필수 요건: Kotlin 경험\n우대 사항: Terraform 경험\n채용 절차\n영업 면접');
  await app.dialog.getByRole('button', { name: '공고 저장' }).click();
  const panel = page.getByRole('region', { name: '공고 요건별 근거' });
  await expect(panel.getByText('Kotlin 경험')).toBeVisible();
  await expect(panel.getByText(/Spring Boot \+ Kotlin/)).toBeVisible();
  await expect(panel.getByText(/영업 면접/)).toHaveCount(0);
  await panel.getByRole('button', { name: '확인 필요 1' }).click();
  await expect(panel.getByText('Kotlin 경험')).toHaveCount(0);
  await expect(panel.getByText('Terraform 경험')).toBeVisible();
  await panel.getByRole('button', { name: 'AI로 요건 분류' }).click();
  await expect(panel.getByText(/기본 분류를 표시/)).toBeVisible();
  await expect(panel.getByText('Kotlin 경험')).toBeVisible();
});

test('작은 화면에서 긴 요건 목록을 키보드로 스크롤할 수 있다', async ({ app, page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const description = ['주요 업무', ...Array.from({ length: 10 }, (_, n) => `- 주문 서비스 ${n + 1}단계 운영과 자동화 경험`)].join('\n');
  const job = await (await page.request.post('/api/jobs', { data: { company: '예시 회사', title: '운영 담당자', description } })).json();
  await app.open(`#/jobs/${job.id}`);
  const list = page.getByRole('list', { name: '공고 요건 목록' });
  await expect(list).toBeVisible();
  await list.focus();
  await expect(list).toBeFocused();
  await page.keyboard.press('PageDown');
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await app.expectAccessible();
});
