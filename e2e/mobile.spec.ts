import { expect, test } from './fixtures';

const PAGES = ['#/home', '#/resume', '#/resume/list', '#/jobs', '#/tracker', '#/profile', '#/resume/import', '#/settings', '#/welcome'];

test.describe('모바일', () => {
  test('아래 탭 바로 화면을 오간다', async ({ app, page }) => {
    await app.open('#/home');
    await expect(page.getByRole('navigation', { name: '아래 메뉴' })).toBeVisible();
    await app.nav('공고');
    await expect(page.locator('h1')).toHaveText('공고');
    await app.nav('지원 현황');
    await expect(page.locator('h1')).toHaveText('지원 현황');
  });

  test('AI 패널은 아래에 붙어 있고 입력하면 펼쳐진다', async ({ app, page }) => {
    await app.open();
    const panel = page.locator('.dym-ai');
    await expect(app.chatInput).toBeInViewport();
    await expect(panel).not.toHaveAttribute('data-open', '');
    await app.chatInput.click();
    await expect(panel).toHaveAttribute('data-open', '');
    await page.getByRole('button', { name: '대화 접기' }).click();
    await expect(panel).not.toHaveAttribute('data-open', '');
  });

  test('이력서 종이가 화면 폭에 맞춰 줄어든다', async ({ app, page }) => {
    await app.open();
    const box = await page.locator('.dym-paper').boundingBox();
    expect(box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    await expect(app.item('b-paynote-1')).toBeVisible();
  });

  for (const hash of PAGES) {
    test(`가로 스크롤이 생기지 않는다 ${hash}`, async ({ app, page }) => {
      await app.open(hash);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
});

test.describe('접근성', () => {
  for (const hash of PAGES) {
    test(`WCAG AA 자동 검사 ${hash}`, async ({ app }) => {
      await app.open(hash);
      await app.expectAccessible();
    });
  }
});
