import { expect, test } from './fixtures';

test.describe('프로필 (누가 쓰나요?)', () => {
  test.use({ noProfile: true, firstVisit: true });

  test('처음 열면 프로필을 고르고, 고른 프로필로 들어간다', async ({ app, page }) => {
    void app;
    await page.goto('/#/welcome');
    await expect(page.getByRole('heading', { name: '누가 쓰나요?' })).toBeVisible();
    await page.getByRole('button', { name: '나', exact: true }).click();
    await expect(page).toHaveURL(/#\/home$/);
    await expect(page.getByRole('heading', { level: 1, name: '공고', exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: '프로필 메뉴: 나' })).toBeVisible();
  });

  test('프로필을 추가하면 홈으로 이동하고 데이터가 따로 관리된다', async ({ app, page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: '프로필 추가' }).click();
    await app.dialog.getByLabel('이름').fill('동생');
    await app.dialog.getByRole('radio', { name: '옥' }).click();
    await app.dialog.getByRole('button', { name: '프로필 만들기' }).click();
    await expect(page).toHaveURL(/#\/home$/);
    await page.getByRole('banner').getByRole('link', { name: '설정' }).click();
    await page.getByRole('button', { name: '처음 설정 다시 하기' }).click();
    await expect(page.getByLabel('이름', { exact: true })).toHaveValue('동생');
    await page.getByRole('button', { name: '내 이력서 만들기' }).click();
    await expect(page.locator('h1')).toHaveText('동생 이력서');

    // 프로필 메뉴에서 「나」로 바꾸면 예시 이력서만 보인다.
    await page.getByRole('button', { name: '프로필 메뉴: 동생' }).click();
    await page.getByRole('menuitem', { name: '나', exact: true }).click();
    await expect(page.getByRole('button', { name: '프로필 메뉴: 나' })).toBeVisible();
    await app.nav('이력서');
    await expect(page.locator('.hk-list__item')).toHaveCount(1);
    await expect(page.locator('.hk-list__item')).toContainText('예시 이력서');
  });

  test('PIN을 건 프로필은 PIN을 맞혀야 들어간다', async ({ app, page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: '프로필 추가' }).click();
    await app.dialog.getByLabel('이름').fill('잠금');
    await app.dialog.getByRole('switch', { name: /PIN으로 잠그기/ }).check({ force: true });
    await app.dialog.getByLabel('PIN 숫자 4자리').fill('1234');
    await app.dialog.getByRole('button', { name: '프로필 만들기' }).click();
    await expect(page).toHaveURL(/#\/home$/);

    await page.getByRole('button', { name: '프로필 메뉴: 잠금' }).click();
    await page.getByRole('menuitem', { name: '프로필 나가기' }).click();
    await page.getByRole('button', { name: '잠금 (PIN 잠금)' }).click();
    await app.dialog.getByLabel('PIN 숫자 4자리').fill('0000');
    await app.dialog.getByRole('button', { name: '들어가기' }).click();
    await expect(app.dialog.locator('.hk-banner--danger')).toContainText('PIN이 맞지 않습니다');
    await app.dialog.getByLabel('PIN 숫자 4자리').fill('1234');
    await app.dialog.getByRole('button', { name: '들어가기' }).click();
    await expect(page).toHaveURL(/#\/home$/);
    await expect(page.getByRole('button', { name: '프로필 메뉴: 잠금' })).toBeVisible();
  });

  test('프로필 관리에서 이름을 바꾸고 삭제한다', async ({ app, page, request }) => {
    await page.request.post('/api/profiles', { data: { name: '임시' } });
    await page.request.post('/api/profiles/leave');
    await page.goto('/');
    await page.getByRole('button', { name: '프로필 관리' }).click();
    await expect(page.getByRole('heading', { name: '프로필 관리' })).toBeVisible();
    await page.getByRole('button', { name: '임시 프로필 편집' }).click();
    await app.dialog.getByLabel('이름').fill('바꾼 이름');
    await app.dialog.getByRole('button', { name: '변경 사항 저장' }).click();
    await app.toast('프로필을 저장했습니다.');
    await page.getByRole('button', { name: '바꾼 이름 프로필 편집' }).click();
    await app.dialog.getByRole('button', { name: '프로필 삭제' }).click();
    await page.locator('dialog[open]').last().getByRole('button', { name: '프로필 삭제' }).click();
    await app.toast('프로필을 삭제했습니다.');
    await expect(page.getByRole('button', { name: '바꾼 이름 프로필 편집' })).toHaveCount(0);
    // 기본 프로필은 지울 수 없다.
    await page.getByRole('button', { name: '나 프로필 편집' }).click();
    await expect(app.dialog.getByRole('button', { name: '프로필 삭제' })).toHaveCount(0);
    void request;
  });

  test('접근성', async ({ app, page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: '누가 쓰나요?' })).toBeVisible();
    await app.expectAccessible();
  });
});

test('프로필 복사본에는 경력 그래프와 이력서가 담기고 이후 변경은 독립적이다', async ({ app, page }) => {
  await app.open('#/home');
  const original = (await (await page.request.get('/api/resumes')).json())[0];
  const job = await page.request.post('/api/jobs', { data: { company: '복사 검증', title: '서버 개발', description: 'Kotlin' } });
  expect(job.status()).toBe(201);
  expect(
    (
      await page.request.post('/api/career/memos', {
        data: {
          text: '정산과 Kotlin',
          draft: {
            items: [
              { kind: 'projects', name: '정산', detail: '배치 운영' },
              { kind: 'skills', name: 'Kotlin', detail: '' },
            ],
            links: [{ from: 0, to: 1, label: '사용 기술' }],
          },
        },
      })
    ).status(),
  ).toBe(201);
  const career = await (await page.request.get('/api/career')).json();
  expect((await page.request.post('/api/mcp/key', { data: {} })).status()).toBe(201);
  await page.getByRole('button', { name: '프로필 메뉴: 나' }).click();
  await page.getByRole('menuitem', { name: '프로필 나가기' }).click();
  await page.getByRole('button', { name: '프로필 관리' }).click();
  await page.getByRole('button', { name: '나 프로필 편집' }).click();
  await page.getByRole('button', { name: '프로필 복사' }).click();
  const dialog = page.getByRole('dialog', { name: '프로필 복사' });
  await dialog.getByLabel('이름').fill('나 스냅샷');
  await dialog.getByRole('button', { name: '복사본 만들기' }).click();
  await page.getByRole('button', { name: '완료', exact: true }).click();
  await page.getByRole('button', { name: '나 스냅샷', exact: true }).click();
  await page.getByRole('button', { name: '프로필 메뉴: 나 스냅샷' }).waitFor();
  expect(await (await page.request.get('/api/career')).json()).toEqual(career);
  expect(await (await page.request.get('/api/mcp/key')).json()).toEqual({ createdAt: null });
  const { id: jobId } = await job.json();
  expect((await page.request.get(`/api/jobs/${jobId}`)).status()).toBe(200);
  expect((await page.request.delete(`/api/editor/resumes/${original.id}`)).status()).toBe(204);
  await page.request.post('/api/profiles/default/select', { data: {} });
  expect((await page.request.get(`/api/resumes/${original.id}`)).status()).toBe(200);
});
