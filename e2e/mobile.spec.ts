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

  test('공고와 연결 서류가 모바일 폭 안에 표시된다', async ({ app, page }) => {
    const job = await page.request.post('/api/jobs', {
      data: {
        company: '긴 회사명 테스트 플랫폼 인프라 운영 팀',
        title: `InfrastructurePlatform${'Engineering'.repeat(6)}`,
        description: `Kubernetes 운영 및 배포 자동화\nhttps://example.org/${'long'.repeat(30)}`,
      },
    });
    await expect(job).toBeOK();
    const { id } = await job.json();
    const [resume] = await (await page.request.get('/api/resumes')).json();
    await expect(await page.request.put(`/api/jobs/${id}/documents/${resume.id}`, { data: { primary: true } })).toBeOK();

    await app.open('#/jobs');
    const row = page.getByRole('list', { name: '공고 목록' }).getByRole('link');
    await expect(row).toContainText('서류 1개');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await row.click();
    await expect(page.getByRole('region', { name: '지원 서류' }).getByRole('link', { name: resume.title, exact: true })).toBeVisible();
    const dialog = page.getByRole('dialog', { name: '긴 회사명 테스트 플랫폼 인프라 운영 팀' });
    expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
    await app.expectAccessible();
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
