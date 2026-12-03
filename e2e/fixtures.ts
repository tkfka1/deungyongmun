import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';

export { expect };

export const test = base.extend<{ app: App; firstVisit: boolean }>({
  /** true면 처음 설정을 하지 않은 새 설치 상태로 시작한다. */
  firstVisit: [false, { option: true }],
  app: async ({ page, request, firstVisit }, use) => {
    await request.post(firstVisit ? '/__e2e/reset?onboarding=1' : '/__e2e/reset');
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      // 가져오기 미리보기는 스크립트를 막은 iframe이라, Playwright 자체 스크립트가 막혔다는 경고가 난다.
      if (m.type() === 'error' && !m.text().startsWith("Blocked script execution in 'about:srcdoc'")) errors.push(m.text());
    });
    await use(new App(page));
    // 화면에서 처리되지 않은 오류가 나면 실패로 본다.
    expect(errors, '브라우저 콘솔 오류').toEqual([]);
  },
});

export class App {
  constructor(readonly page: Page) {}

  async open(hash = '#/resume') {
    await this.page.goto(`/${hash}`);
    await expect(this.page.locator('h1')).toBeVisible();
  }

  /** 이력서 미리보기 iframe 안 */
  get paper() {
    return this.page.frameLocator('iframe.dym-paper__frame');
  }

  item(id: string) {
    return this.paper.locator(`[data-item="${id}"]`);
  }

  get chatInput() {
    return this.page.locator('#composer-input');
  }

  /** 열린 대화상자 */
  get dialog() {
    return this.page.locator('dialog[open]');
  }

  async nav(label: string) {
    await this.page.locator('.hk-sidebar').getByRole('link', { name: label, exact: true }).click();
  }

  async toast(text: string | RegExp) {
    await expect(this.page.locator('.hk-toast').filter({ hasText: text })).toBeVisible();
  }

  /** WCAG 2.1 AA 자동 검사. 위반이 있으면 규칙과 대상을 보여 주며 실패한다. */
  async expectAccessible() {
    // 대화상자 등장 같은 짧은 애니메이션이 끝나야 색 대비를 제대로 잰다.
    await this.page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY)
          .map((a) => a.finished.catch(() => undefined)),
      ),
    );
    const result = await new AxeBuilder({ page: this.page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      // 이력서 종이(iframe)는 PDF와 같은 문서라 화면 규칙 밖에 둔다.
      .exclude('iframe.dym-paper__frame')
      .analyze();
    const found = result.violations.map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
    expect(found).toEqual([]);
  }
}
