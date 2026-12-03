import { expect, test } from './fixtures';

const PAGES = ['#/resume', '#/jobs', '#/tracker', '#/profile', '#/profile/import', '#/settings', '#/welcome'];

test.describe('모바일', () => {
  test('햄버거 메뉴: 열고, 링크를 누르면 닫히고, Esc로 닫힌다', async ({ app, page }) => {
    await app.open();
    const shell = page.locator('.hk-shell');
    const toggle = page.locator('.hk-main__header [data-hk-action="nav-toggle"]');
    await toggle.click();
    await expect(shell).toHaveAttribute('data-drawer', 'open');
    await expect(page.locator('.hk-sidebar')).toHaveAttribute('role', 'dialog');
    await app.nav('공고');
    await expect(shell).not.toHaveAttribute('data-drawer', 'open');
    await expect(page.locator('h1')).toHaveText('공고');

    await toggle.click();
    await expect(shell).toHaveAttribute('data-drawer', 'open');
    // 열리면 포커스가 현재 메뉴로 들어간다.
    await expect(page.locator('.hk-sidebar [aria-current="page"]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(shell).not.toHaveAttribute('data-drawer', 'open');
    await expect(toggle).toBeFocused();
  });

  test('채팅은 아래에 붙어 있고 입력하면 펼쳐진다', async ({ app, page }) => {
    await app.open();
    const shell = page.locator('.hk-shell');
    await expect(app.chatInput).toBeInViewport();
    await expect(shell).not.toHaveAttribute('data-sheet', 'expanded');
    await app.chatInput.click();
    await expect(shell).toHaveAttribute('data-sheet', 'expanded');
    await page.keyboard.press('Escape');
    await expect(shell).not.toHaveAttribute('data-sheet', 'expanded');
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
