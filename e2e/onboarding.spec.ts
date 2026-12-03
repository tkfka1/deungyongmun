import { expect, test } from './fixtures';

test.describe('처음 설정', () => {
  test.use({ firstVisit: true });

  test('처음 접속하면 처음 설정으로 가고, 새로 쓰기로 내 이력서를 만든다', async ({ app, page }) => {
    await page.goto('/#/resume');
    await expect(page).toHaveURL(/#\/welcome$/);
    await expect(page.locator('h1')).toHaveText('등용문에 오신 것을 환영합니다');

    // 이름은 프로필 이름으로 미리 채워진다. 지우고 만들면 이유를 알려 준다.
    await expect(page.getByLabel('이름', { exact: true })).toHaveValue('나');
    await page.getByLabel('이름', { exact: true }).fill('');
    await page.getByRole('button', { name: '내 이력서 만들기' }).click();
    await expect(page.getByText('이름을 입력해 주세요')).toBeVisible();
    await expect(page.getByLabel('이름', { exact: true })).toBeFocused();

    await page.getByLabel('이름', { exact: true }).fill('홍길동');
    await page.getByLabel(/한 줄 소개/).fill('백엔드 개발자');
    await page.getByLabel(/링크/).fill('github.com/hong\n\nblog.example.com');
    // 설치된 CLI(테스트 서버의 Claude Code)가 켜져 있다.
    await expect(page.getByRole('switch', { name: /Claude Code/ })).toBeChecked();
    await page.getByRole('button', { name: '내 이력서 만들기' }).click();

    await expect(page).toHaveURL(/#\/profile\/[\w-]+$/);
    await expect(page.locator('h1')).toHaveText('홍길동 이력서');
    await expect(page.getByLabel('이름', { exact: true })).toHaveValue('홍길동');
    await app.toast('내 이력서를 만들었습니다');

    // 예시 이력서는 지워지고 내 이력서만 남는다.
    await app.nav('내 경력');
    await expect(page.locator('.hk-list__item')).toHaveCount(1);
    await expect(page.locator('.hk-list__item')).toContainText('홍길동 이력서');

    // 다시 열어도 처음 설정으로 가지 않는다.
    await page.goto('/#/resume');
    await expect(page).toHaveURL(/#\/resume$/);
    await expect(page.locator('h1')).toHaveText('홍길동 이력서');

    // 새 이력서에도 기본 정보가 채워진다.
    await app.nav('내 경력');
    await page.getByRole('button', { name: '새 이력서' }).click();
    await expect(page.getByLabel('이름', { exact: true })).toHaveValue('홍길동');
  });

  test('가져오기를 고르면 가져오기 화면으로 간다', async ({ app, page }) => {
    await app.open('#/welcome');
    await page.getByRole('radio', { name: /가진 이력서 가져오기/ }).check();
    await expect(page.getByRole('heading', { name: '2. 내 기본 정보' })).toHaveCount(0);
    await page.getByRole('button', { name: '이력서 가져오러 가기' }).click();
    await expect(page).toHaveURL(/#\/profile\/import$/);
    await expect(page.locator('h1')).toHaveText('이력서 가져오기');
  });

  test('나중에 하기는 예시 이력서를 남기고 넘어간다', async ({ app, page }) => {
    await app.open('#/welcome');
    await page.getByRole('button', { name: '나중에 하기' }).click();
    await expect(page.locator('h1')).toHaveText('예시 이력서 (가상 인물)');
    await page.reload();
    await expect(page).toHaveURL(/#\/resume$/);
    await expect(page.locator('h1')).toHaveText('예시 이력서 (가상 인물)');
  });

  test('설정에서 처음 설정을 다시 할 수 있다', async ({ app, page }) => {
    await app.open('#/welcome');
    await page.getByRole('button', { name: '나중에 하기' }).click();
    await page.getByRole('banner').getByRole('link', { name: '설정' }).click();
    await page.getByRole('button', { name: '처음 설정 다시 하기' }).click();
    await expect(page).toHaveURL(/#\/welcome$/);
  });

  test('접근성', async ({ app }) => {
    await app.open('#/welcome');
    await app.expectAccessible();
  });
});
