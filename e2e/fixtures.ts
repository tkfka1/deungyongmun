import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type APIRequestContext, type Page } from '@playwright/test';

export { expect };

export const test = base.extend<{ app: App; firstVisit: boolean; noProfile: boolean }>({
  /** true면 프로필을 고르지 않은 채 시작한다 (「누가 쓰나요?」 화면). */
  noProfile: [false, { option: true }],
  /** true면 처음 설정을 하지 않은 새 설치 상태로 시작한다. */
  firstVisit: [false, { option: true }],
  app: async ({ page, request, firstVisit, noProfile }, use) => {
    await request.post(firstVisit ? '/__e2e/reset?onboarding=1' : '/__e2e/reset');
    // 기본 프로필로 들어간다 (쿠키는 브라우저 컨텍스트에 저장된다).
    if (!noProfile) {
      await page.request.post('/api/profiles/default/select', { data: {} });
      await request.post('/api/profiles/default/select', { data: {} });
    }
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      // 가져오기 미리보기는 스크립트를 막은 iframe이라, Playwright 자체 스크립트가 막혔다는 경고가 난다.
      if (m.type() !== 'error') return;
      const t = m.text();
      if (t.startsWith("Blocked script execution in 'about:srcdoc'")) return;
      // 틀린 PIN(403)처럼 화면이 알려 주는 예상된 거절은 브라우저가 콘솔에도 남긴다.
      if (/status of 40[39]/.test(t)) return;
      errors.push(t);
    });
    await use(new App(page, request, firstVisit, noProfile));
    // 화면에서 처리되지 않은 오류가 나면 실패로 본다.
    expect(errors, '브라우저 콘솔 오류').toEqual([]);
  },
});

export class App {
  constructor(
    readonly page: Page,
    private request: APIRequestContext,
    private firstVisit: boolean,
    private noProfile: boolean,
  ) {}

  async useAgentMode() {
    await this.request.post('/__e2e/reset?agent=1' + (this.firstVisit ? '&onboarding=1' : ''));
    if (!this.noProfile) {
      for (const client of [this.page.request, this.request]) await expect(await client.post('/api/profiles/default/select', { data: {} })).toBeOK();
    }
  }

  async open(hash = '#/resume') {
    await this.page.goto(`/${hash}`);
    await expect(this.page.locator('h1').first()).toBeVisible();
  }

  /** 공고 비교에서 제외되는 초기 예시와 별도로 일반 이력서를 등록한다. */
  async addGeneralResume() {
    const data = {
      version: 1,
      basics: { name: '테스트 지원자', links: [] },
      sections: [
        {
          id: 'experience',
          kind: 'experience',
          title: '경력',
          entries: [
            {
              id: 'orders',
              title: '가상 주문 서비스',
              period: '2020.01 – 2024.01',
              bullets: [{ id: 'order-api', text: 'Spring Boot + Kotlin 기반 주문 API 개발' }],
            },
          ],
        },
      ],
    };
    await expect(await this.page.request.post('/api/editor/resumes', { data: { title: '기본 이력서', data } })).toBeOK();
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

  /** 공고와 포트폴리오는 모바일에서 아래 탭 바를 사용한다. 서류와 지원 공고는 항상 상단에 있다. */
  async nav(label: '공고' | '포트폴리오' | '이력서' | '지원 공고') {
    if (label === '이력서' || label === '지원 공고') {
      const tools = this.page.getByRole('navigation', { name: '서류 및 지원' });
      await tools.getByRole('link', { name: label === '이력서' ? '이력서 보관함' : label, exact: true }).click();
      return;
    }
    const top = this.page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: label, exact: true });
    if (await top.isVisible()) await top.click();
    else await this.page.getByRole('navigation', { name: '아래 메뉴' }).getByRole('link', { name: label, exact: true }).click();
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
