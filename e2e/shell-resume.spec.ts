import { expect, test } from './fixtures';

test.describe('셸', () => {
  test('상단 메뉴로 모든 화면을 오간다', async ({ app, page }) => {
    await app.open('#/home');
    for (const [label, h1, hash] of [
      ['공고', '공고', '#/jobs'],
      ['지원 현황', '지원 현황', '#/tracker'],
      ['내 경력', '내 경력', '#/profile'],
      ['이력서', '이력서 목록', '#/resume/list'],
      ['홈', '예시 이력서 (가상 인물)', '#/home'],
    ] as const) {
      await app.nav(label);
      await expect(page).toHaveURL(new RegExp(`${hash}$`));
      await expect(page.locator('h1').first()).toHaveText(h1);
      await expect(page.getByRole('navigation', { name: '주 메뉴' }).locator('[aria-current="page"]')).toHaveText(label);
      await expect(page).toHaveTitle(`${label} · 登龍門`);
    }
    await page.getByRole('banner').getByRole('link', { name: '설정' }).click();
    await expect(page.locator('h1')).toHaveText('설정');
  });

  test('주소로 바로 들어가고 뒤로 가기가 된다', async ({ app, page }) => {
    await app.open('#/tracker');
    await expect(page.locator('h1')).toHaveText('지원 현황');
    await app.nav('공고');
    await page.goBack();
    await expect(page.locator('h1')).toHaveText('지원 현황');
  });

  test('화면은 어둡고, 이력서 종이는 밝게 둔다', async ({ app }) => {
    await app.open();
    await expect(app.page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(app.paper.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('홈: 빌보드에서 이어서 다듬기, 카드 줄에서 이력서를 연다', async ({ app, page }) => {
    await app.open('#/home');
    await expect(page.locator('.dym-hero__kicker')).toHaveText('이어서 다듬기');
    await page.getByRole('link', { name: '이어서 다듬기' }).click();
    await expect(page).toHaveURL(/#\/resume\/[\w-]+$/);
    await expect(page.locator('h1')).toHaveText('예시 이력서 (가상 인물)');
    await app.nav('홈');
    const row = page.getByRole('region', { name: '내 이력서' });
    await row.getByRole('button', { name: '새 이력서' }).click();
    await app.toast('새 이력서를 만들었습니다.');
    await expect(page).toHaveURL(/#\/resume\/edit\/[\w-]+$/);
  });
});

test.describe('이력서', () => {
  test('문장을 눌러 체크하고 메모를 남기면 다시 열어도 남아 있다', async ({ app, page }) => {
    await app.open();
    await app.item('b-paynote-3').click();
    await expect(app.item('b-paynote-3')).toHaveClass(/dym-checked/);
    await expect(page.getByRole('heading', { name: '체크한 문장 1곳' })).toBeVisible();
    await expect(page.locator('.dym-context')).toContainText('체크 1곳');

    const memo = page.getByRole('textbox', { name: /MySQL 슬로우 쿼리/ });
    await memo.fill('숫자를 앞으로');
    await memo.press('Enter');
    await expect(page.locator('.dym-context')).toContainText('메모 있음');

    await page.reload();
    await expect(page.getByRole('textbox', { name: /MySQL 슬로우 쿼리/ })).toHaveValue('숫자를 앞으로');
    await expect(app.item('b-paynote-3')).toHaveAttribute('data-note', '숫자를 앞으로');
  });

  test('체크 해제는 패널과 미리보기 양쪽에서 된다', async ({ app, page }) => {
    await app.open();
    await app.item('b-paynote-1').click();
    await app.item('b-paynote-2').click();
    await expect(page.getByRole('heading', { name: '체크한 문장 2곳' })).toBeVisible();
    await page.getByRole('button', { name: /Spring Boot \+ Kotlin.* 체크 해제/ }).click();
    await expect(page.getByRole('heading', { name: '체크한 문장 1곳' })).toBeVisible();
    await app.item('b-paynote-2').click();
    await expect(page.getByRole('heading', { name: /체크한 문장/ })).toHaveCount(0);
  });

  test('키보드로도 문장을 체크한다', async ({ app }) => {
    await app.open();
    const item = app.item('b-paynote-5');
    await expect(item).toHaveAttribute('role', 'button');
    await item.focus();
    await item.press('Enter');
    await expect(item).toHaveAttribute('aria-pressed', 'true');
  });

  test('PDF를 내려받는다', async ({ app, page }) => {
    await app.open();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'PDF 내려받기' }).click();
    const file = await download;
    const path = await file.path();
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(path).subarray(0, 5).toString()).toBe('%PDF-');
    await expect(page.locator('.hk-banner--danger')).toHaveCount(0);
  });

  test('여러 문서 중 제목으로 검색해 연다', async ({ app, page, request }) => {
    const created = await request.post('/api/editor/resumes', { data: { title: '두 번째 이력서' } });
    expect(created.ok()).toBeTruthy();
    await app.open();
    await page.getByRole('button', { name: '문서 바꾸기' }).click();
    const picker = page.getByRole('dialog', { name: '문서 바꾸기' });
    await picker.getByRole('searchbox', { name: '문서 검색' }).fill('없는 문서');
    await expect(picker.getByRole('status')).toHaveText('검색어와 일치하는 문서가 없습니다.');
    await picker.getByRole('searchbox', { name: '문서 검색' }).fill('두 번째');
    await picker.getByRole('link', { name: '두 번째 이력서' }).click();
    await expect(page.locator('h1')).toHaveText('두 번째 이력서');
  });
});
