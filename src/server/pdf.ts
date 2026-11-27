// PDF 출력: 미리보기와 같은 HTML을 Chromium으로 인쇄한다.
// 폰트는 네트워크 없이 패키지 안의 Noto Sans KR을 쓴다.
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import type { Browser } from 'playwright';

/** PDF 렌더링 때 폰트 요청을 가로챌 내부 주소. 실제 네트워크로 나가지 않는다. */
export const PDF_FONT_BASE = 'http://deungyongmun.internal/fonts/';

const FONT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

export class PdfUnavailableError extends Error {}

/** fonts/ 아래 상대 경로를 실제 파일로 바꾼다. 폴더 밖으로 나가는 경로는 막는다. */
export async function readFontFile(fontDir: string, relative: string): Promise<{ body: Buffer; type: string } | null> {
  const type = FONT_TYPES[extname(relative)];
  if (!type) return null;
  const full = normalize(join(fontDir, relative));
  if (!full.startsWith(fontDir + sep)) return null;
  try {
    return { body: await readFile(full), type };
  } catch {
    return null;
  }
}

export class PdfRenderer {
  private browser: Promise<Browser> | null = null;

  constructor(private fontDir: string) {}

  private async launch(): Promise<Browser> {
    const { chromium } = await import('playwright');
    const attempts: { label: string; run: () => Promise<Browser> }[] = [
      { label: 'Playwright Chromium', run: () => chromium.launch() },
      { label: 'Chrome', run: () => chromium.launch({ channel: 'chrome' }) },
      { label: 'Edge', run: () => chromium.launch({ channel: 'msedge' }) },
    ];
    for (const a of attempts) {
      try {
        return await a.run();
      } catch {
        /* 다음 브라우저 시도 */
      }
    }
    throw new PdfUnavailableError(
      'PDF를 만들 브라우저를 찾지 못했습니다. 터미널에서 `npx playwright install chromium`을 한 번 실행한 뒤 다시 시도하세요.',
    );
  }

  private getBrowser(): Promise<Browser> {
    if (!this.browser) {
      this.browser = this.launch();
      this.browser.catch(() => {
        this.browser = null;
      });
    }
    return this.browser;
  }

  async render(html: string): Promise<Buffer> {
    const browser = await this.getBrowser();
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      // 외부 요청은 모두 막고, 폰트만 패키지 파일로 돌려준다.
      await page.route('**/*', async (route) => {
        const url = route.request().url();
        if (url.startsWith(PDF_FONT_BASE)) {
          const file = await readFontFile(this.fontDir, decodeURIComponent(url.slice(PDF_FONT_BASE.length)));
          if (file) return route.fulfill({ status: 200, body: file.body, contentType: file.type });
          return route.fulfill({ status: 404, body: '' });
        }
        return route.abort();
      });
      await page.setContent(html, { waitUntil: 'load' });
      await page.evaluate('document.fonts.ready.then(() => undefined)');
      const pdf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true });
      return Buffer.from(pdf);
    } finally {
      await context.close();
    }
  }

  async close(): Promise<void> {
    if (!this.browser) return;
    const b = await this.browser.catch(() => null);
    this.browser = null;
    await b?.close();
  }
}
