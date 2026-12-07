import { expect, test } from './fixtures';

test('경력 메모가 프로필별 그래프에 저장되고 이력서로 이어진다', async ({ app, page }) => {
  await app.open('#/profile');
  await page.getByRole('link', { name: '경력 기록' }).click();
  await page.getByLabel('경력 메모').fill('정산 배치, Kotlin, 장애 대응');
  await page.getByRole('button', { name: 'AI로 정리' }).click();
  await expect(page.getByText('정산 배치 → 사용 기술 → Kotlin')).toBeVisible();
  await page.getByRole('button', { name: '경력 기록에 저장' }).click();
  await expect(page.getByRole('status')).toContainText('저장했습니다');
  await page.reload();
  await expect(page.getByText('사용 기술 · Kotlin')).toBeVisible();
  const graph = await (await page.request.get('/api/career')).json();
  expect(graph.items).toHaveLength(2);
  expect(graph.links).toHaveLength(1);

  await page.getByRole('checkbox', { name: '정산 배치 · 프로젝트' }).check();
  await page.getByRole('button', { name: '선택한 기록으로 이력서 만들기' }).click();
  await expect(page.getByRole('heading', { name: '경력 기록으로 만든 이력서' })).toBeVisible();
  const id = new URL(page.url()).hash.split('/').at(-1);
  const resume = await (await page.request.get(`/api/resumes/${id}`)).json();
  expect(resume.data.sections[0].entries[0].bullets[0].text).toBe('장애 대응');

  const another = await page.request.post('/api/profiles', { data: { name: '다른 프로필' } });
  expect(another.status()).toBe(201);
  expect(await (await page.request.get('/api/career')).json()).toEqual({ items: [], links: [] });
});
