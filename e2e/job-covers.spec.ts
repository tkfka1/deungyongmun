import type { Locator } from '@playwright/test';
import sharp from 'sharp';
import { expect, test } from './fixtures';

const company = '가상서점';
const source = 'https://example.org/company/office';

async function imageFile(width: number, height: number, background: string) {
  const buffer = await sharp({ create: { width, height, channels: 3, background } })
    .png()
    .toBuffer();
  return { name: 'cover.png', mimeType: 'image/png', buffer };
}

// 이미지 태그만 렌더링된 경우와 실제로 해당 크기의 파일을 읽은 경우를 구분한다.
async function expectImage(scope: Locator, size: 'thumb' | 'wide' | 'full', kind: 'posting' | 'company') {
  const image = scope.locator(`img[src*="/cover?"][src*="size=${size}"]`);
  await expect(image).toBeVisible();
  await image.scrollIntoViewIfNeeded();
  const dimension = kind === 'company' ? 'naturalWidth' : 'naturalHeight';
  const sizes = kind === 'company' ? { thumb: 640, wide: 1680, full: 2100 } : { thumb: 960, wide: 2200, full: 2420 };
  await expect(image).toHaveJSProperty(dimension, sizes[size]);
  const src = new URL((await image.getAttribute('src'))!, scope.page().url());
  expect(src.origin).toBe(new URL(scope.page().url()).origin);
  expect(src.pathname).toMatch(/^\/api\/jobs\/[\w-]+\/cover$/);
  expect(src.searchParams.get('revision')).toBeTruthy();
  return src;
}

for (const mobile of [false, true]) {
  test.describe(mobile ? '모바일' : '데스크톱', () => {
    test.use({ viewport: mobile ? { width: 360, height: 800 } : { width: 1440, height: 900 }, isMobile: mobile, hasTouch: mobile });

    test('에이전트 모드에서 회사 사진을 공유하고 공고 캡처로 교체한 뒤 삭제한다', async ({ app, page, request, baseURL }) => {
      await app.useAgentMode();
      const external: string[] = [];
      await page.route(/^https?:/, async (route) => {
        const url = new URL(route.request().url());
        if (url.origin === new URL(baseURL!).origin) return route.continue();
        external.push(url.origin);
        await route.abort();
      });
      await expect(await request.post('/api/jobs', { data: { company, title: '디자이너', description: '웹 디자인' } })).toBeOK();
      await app.open('#/jobs');
      await page.getByRole('button', { name: '공고 추가', exact: true }).click();
      const add = page.getByRole('dialog', { name: '공고 추가' });
      await expect(add.getByRole('button', { name: /Muse로 공고/ })).toBeVisible();
      await add.getByRole('checkbox', { name: /맞춤 이력서/ }).uncheck();
      await add.getByLabel('회사명').fill(company);
      await add.getByLabel('공고명').fill('서버 개발자');
      await add.getByLabel('공고 본문').fill('주문 시스템 개발');
      const chooser = page.waitForEvent('filechooser');
      await add.getByRole('button', { name: '이미지 추가' }).click();
      await (await chooser).setFiles(await imageFile(2100, 1120, 'navy'));
      await add.getByLabel('이미지 종류').selectOption('company');
      await add.getByLabel('이미지 출처').fill(source);
      await expect(add.getByAltText('회사 이미지 미리보기')).toBeVisible();
      await add.getByRole('button', { name: '공고 저장', exact: true }).click();

      const detail = page.getByRole('dialog', { name: company });
      const close = detail.getByRole('button', { name: '공고 닫기' });
      const view = detail.getByRole('button', { name: '이미지 보기' });
      const editor = page.getByRole('dialog', { name: '공고 이미지', exact: true });
      const list = page.getByRole('list', { name: '공고 목록' });
      const primary = list.getByRole('link', { name: /서버 개발자/ });
      const sibling = list.getByRole('link', { name: /디자이너/ });
      const wide = await expectImage(detail, 'wide', 'company');
      await close.click();
      await expect(detail).toBeHidden();
      await expect(page).toHaveURL(/#\/jobs$/);
      await page.reload();
      expect((await expectImage(page.getByRole('region', { name: '추천 공고' }), 'wide', 'company')).href).toBe(wide.href);
      const thumb = await expectImage(primary, 'thumb', 'company');
      expect((await expectImage(sibling, 'thumb', 'company')).href).toBe(thumb.href);
      expect(thumb.searchParams.get('revision')).toBe(wide.searchParams.get('revision'));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      await sibling.click();
      await view.click();
      await expect(editor).toContainText('같은 회사의 다른 공고');
      await expect(editor.getByRole('button', { name: '이미지 삭제' })).toHaveCount(0);
      await expect(editor.getByRole('link', { name: '이미지 출처' })).toHaveAttribute('href', source);
      const full = await expectImage(editor, 'full', 'company');
      expect(full.pathname).toBe(wide.pathname);
      await editor.getByRole('button', { name: '이미지 확대' }).click();
      await editor.getByRole('button', { name: '화면 너비에 맞추기' }).click();
      await editor.getByRole('button', { name: '닫기' }).click();
      await close.click();
      await expect(detail).toBeHidden();

      await primary.click();
      await view.click();
      const replacement = page.waitForEvent('filechooser');
      await editor.getByRole('button', { name: '이미지 교체' }).click();
      await (await replacement).setFiles(await imageFile(880, 2420, 'teal'));
      await expect(editor.getByLabel('이미지 종류')).toHaveValue('posting');
      await editor.getByRole('button', { name: '이미지 저장' }).click();
      await expect(editor).toBeHidden();
      const updated = await expectImage(detail, 'wide', 'posting');
      expect(updated.searchParams.get('revision')).not.toBe(wide.searchParams.get('revision'));
      expect((await request.get(wide.href)).status()).toBe(404);
      await close.click();
      await expect(detail).toBeHidden();
      await expectImage(primary, 'thumb', 'posting');
      await expect(sibling).toBeVisible();
      await expect(sibling.locator('img')).toHaveCount(0);

      await primary.click();
      await view.click();
      await expectImage(editor, 'full', 'posting');
      await expect(editor.getByRole('link', { name: '이미지 출처' })).toHaveCount(0);
      await editor.getByRole('button', { name: '이미지 삭제' }).click();
      await page.getByRole('dialog', { name: '공고 이미지를 삭제할까요?' }).getByRole('button', { name: '삭제', exact: true }).click();
      await expect(detail.getByRole('button', { name: '이미지 추가' })).toBeVisible();
      await close.click();
      await expect(detail).toBeHidden();
      await expect(page).toHaveURL(/#\/jobs$/);
      await page.reload();
      await expect(primary).toBeVisible();
      await expect(sibling).toBeVisible();
      await expect(list.locator('img')).toHaveCount(0);
      expect((await request.get(updated.href)).status()).toBe(404);
      expect(external).toEqual([]);
    });
  });
}
