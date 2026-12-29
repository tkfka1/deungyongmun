import { expect, test } from './fixtures';

test.describe('셸', () => {
  test('두 주 메뉴와 서류 및 지원 메뉴로 이동하고 로고로 공고 목록에 돌아온다', async ({ app, page }) => {
    await app.open('#/home');
    const main = page.getByRole('navigation', { name: '주 메뉴' });
    const tools = page.getByRole('navigation', { name: '서류 및 지원' });
    await expect(main.getByRole('link')).toHaveText(['공고', '포트폴리오']);
    await expect(main.locator('[aria-current="page"]')).toHaveText('공고');
    for (const [label, h1, hash, nav] of [
      ['포트폴리오', '포트폴리오', '#/profile', main],
      ['공고', '공고', '#/jobs', main],
      ['지원 현황', '지원 현황', '#/tracker', tools],
      ['이력서', '이력서 목록', '#/resume/list', tools],
    ] as const) {
      await app.nav(label);
      await expect(page).toHaveURL(new RegExp(`${hash}$`));
      await expect(page.locator('h1').first()).toHaveText(h1);
      await expect(nav.locator('[aria-current="page"]')).toHaveAccessibleName(label === '이력서' ? '이력서 보관함' : label);
      await expect(page).toHaveTitle(`${label} · 登龍門`);
    }
    await page.getByRole('banner').getByRole('link', { name: '설정' }).click();
    await expect(page.locator('h1')).toHaveText('설정');
    await page
      .getByRole('banner')
      .getByRole('link', { name: /登龍門/ })
      .click();
    await expect(page).toHaveURL(/#\/home$/);
    await expect(page.locator('h1')).toHaveText('공고');
    await expect(page).toHaveTitle('공고 · 登龍門');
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

  test('홈에서 공고에 연결한 이력서를 확인하고 다듬은 뒤 보관함에서 새 이력서를 만든다', async ({ app, page, request }) => {
    const job = await request.post('/api/jobs', { data: { company: '예시회사', title: '서버 개발자', description: 'Kotlin 개발 경험' } });
    await expect(job).toBeOK();
    const { id } = await job.json();
    const [resume] = await (await request.get('/api/resumes')).json();
    await expect(await request.put(`/api/jobs/${id}/documents/${resume.id}`, { data: { primary: true } })).toBeOK();
    await app.open('#/home');
    const row = page.getByRole('list', { name: '공고 목록' }).getByRole('link', { name: /예시회사.*서버 개발자/ });
    await expect(row).toContainText('이력서 보기');
    await row.click();
    await expect(page).toHaveURL(new RegExp(`#/jobs/${id}$`));
    const panel = app.dialog.getByRole('region', { name: '맞춤 이력서', exact: true });
    await expect(panel.getByRole('region', { name: '편집본 미리보기' })).toContainText('Kotlin');
    await panel.getByRole('button', { name: '이력서 다듬기' }).click();
    await expect(page).toHaveURL(new RegExp(`#/resume/${resume.id}\\?job=${id}$`));
    await expect(page.locator('h1')).toHaveText(resume.title);
    await app.nav('이력서');
    await page.getByRole('button', { name: '새 이력서' }).click();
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
