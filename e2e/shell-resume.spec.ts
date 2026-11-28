import { expect, test } from './fixtures';

test.describe('셸', () => {
  test('메뉴로 모든 화면을 오간다', async ({ app, page }) => {
    await app.open();
    for (const [label, h1, hash] of [
      ['공고', '공고', '#/jobs'],
      ['지원 현황', '지원 현황', '#/tracker'],
      ['내 경력', '내 경력', '#/profile'],
      ['설정', '설정', '#/settings'],
      ['이력서', '예시 이력서 (가상 인물)', '#/resume'],
    ] as const) {
      await app.nav(label);
      await expect(page).toHaveURL(new RegExp(`${hash}$`));
      await expect(page.locator('h1')).toHaveText(h1);
      await expect(page.locator('.hk-sidebar [aria-current="page"]')).toHaveText(label);
      await expect(page).toHaveTitle(`${label} · 등용문`);
    }
  });

  test('주소로 바로 들어가고 뒤로 가기가 된다', async ({ app, page }) => {
    await app.open('#/tracker');
    await expect(page.locator('h1')).toHaveText('지원 현황');
    await app.nav('공고');
    await page.goBack();
    await expect(page.locator('h1')).toHaveText('지원 현황');
  });

  test('다크 모드 전환이 저장된다', async ({ app, page }) => {
    await app.open();
    await page.getByRole('button', { name: '다크 모드' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    // 이력서 종이는 다크 모드에서도 밝게 둔다.
    await expect(app.paper.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('메뉴와 채팅을 접고 펼친다', async ({ app, page }) => {
    await app.open();
    const shell = page.locator('.hk-shell');
    await page.getByRole('button', { name: '메뉴 접기' }).click();
    await expect(shell).toHaveAttribute('data-sidebar', 'collapsed');
    await page.getByRole('button', { name: '메뉴 열기' }).click();
    await expect(shell).not.toHaveAttribute('data-sidebar', 'collapsed');
    await page.locator('.hk-main__header').getByRole('button', { name: '채팅 닫기' }).click();
    await expect(shell).toHaveAttribute('data-chat', 'closed');
    await page.getByRole('button', { name: '채팅 열기' }).click();
    await expect(shell).not.toHaveAttribute('data-chat', 'closed');
  });

  test('다른 화면에서는 채팅 입력이 막혀 있다', async ({ app }) => {
    await app.open('#/jobs');
    await expect(app.chatInput).toBeDisabled();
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

  test('이력서가 여러 개면 메뉴로 바꾼다', async ({ app, page, request }) => {
    const created = await request.post('/api/editor/resumes', { data: { title: '두 번째 이력서' } });
    expect(created.ok()).toBeTruthy();
    await app.open();
    await page.getByRole('button', { name: '이력서 바꾸기' }).click();
    await page.getByRole('menuitemradio', { name: '두 번째 이력서' }).click();
    await expect(page.locator('h1')).toHaveText('두 번째 이력서');
  });
});
