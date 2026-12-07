import { expect, test } from './fixtures';

test.describe('프로필 (누가 쓰나요?)', () => {
  test.use({ noProfile: true, firstVisit: true });

  test('처음 열면 프로필을 고르고, 고른 프로필로 들어간다', async ({ app, page }) => {
    void app;
    await page.goto('/#/welcome');
    await expect(page.getByRole('heading', { name: '누가 쓰나요?' })).toBeVisible();
    await page.getByRole('button', { name: '나', exact: true }).click();
    await expect(page).toHaveURL(/#\/home$/);
    await expect(page.locator('.dym-hero__kicker')).toHaveText('이어서 다듬기');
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
    await app.nav('내 경력');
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
