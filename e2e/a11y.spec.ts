import { expect, test } from './fixtures';

const PAGES = ['#/home', '#/interviews', '#/resume', '#/resume/list', '#/jobs', '#/tracker', '#/profile', '#/resume/import', '#/settings', '#/welcome'];

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`접근성 (${scheme})`, () => {
    test.use({ colorScheme: scheme });

    for (const hash of PAGES) {
      test(`WCAG AA 자동 검사 ${hash}`, async ({ app }) => {
        await app.open(hash);
        await app.expectAccessible();
      });
    }

    test('제안과 체크가 있는 이력서 화면', async ({ app, page }) => {
      await app.open();
      await app.item('b-paynote-1').click();
      await app.item('b-paynote-4').click();
      await expect(page.getByRole('heading', { name: '체크한 문장 2곳' })).toBeVisible();
      await app.chatInput.fill('다듬어줘');
      await app.chatInput.press('Enter');
      await expect(app.paper.locator('.dym-prop')).toHaveCount(2);
      await expect(page.locator('.hk-banner--warning')).toBeVisible();
      await app.expectAccessible();
    });

    test('대화상자가 열린 상태', async ({ app, page }) => {
      await app.open('#/jobs');
      await page.getByRole('button', { name: '공고 추가', exact: true }).click();
      await expect(app.dialog).toBeVisible();
      await app.expectAccessible();
    });
  });
}
