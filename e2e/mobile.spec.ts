import { expect, test } from './fixtures';

const PAGES = ['#/home', '#/interviews', '#/resume', '#/resume/list', '#/jobs', '#/tracker', '#/profile', '#/resume/import', '#/settings', '#/welcome'];

test.describe('모바일', () => {
  test('아래 탭 바로 화면을 오간다', async ({ app, page }) => {
    await app.open('#/home');
    const tabs = page.getByRole('navigation', { name: '아래 메뉴' });
    await expect(tabs.getByRole('link')).toHaveText(['공고', '포트폴리오', '모의면접']);
    await tabs.getByRole('link', { name: '모의면접' }).click();
    await expect(page.locator('h1')).toHaveText('모의면접');
    await app.nav('포트폴리오');
    await expect(page.locator('h1')).toHaveText('포트폴리오');
    await app.nav('공고');
    await expect(page.locator('h1')).toHaveText('공고');
    await app.nav('지원 공고');
    await expect(page.locator('h1')).toHaveText('지원 공고');
    await app.nav('이력서');
    await expect(page.locator('h1')).toHaveText('이력서 목록');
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

  test('긴 경력 이름과 분류를 줄바꿈하고 검색 후에도 편집할 수 있다', async ({ app, page }) => {
    const category = 'CloudInfrastructure'.repeat(3);
    const name = 'Cloud Platform Infrastructure Operations and Reliability Specialist';
    const created = await page.request.post('/api/career/categories', { data: { name: category } });
    await expect(created).toBeOK();
    const { categories } = await created.json();
    const kind = categories.find((entry: { name: string }) => entry.name === category).id;
    const saved = await page.request.post('/api/career/memos', {
      data: { text: name, draft: { items: [{ kind, name, detail: '운영 경험' }], links: [] } },
    });
    await expect(saved).toBeOK();
    await app.open('#/profile');
    const records = page.getByRole('region', { name: '저장한 기록' });
    const item = records.getByRole('button', { name, exact: true });
    await expect(item).toBeVisible();
    await records.getByRole('combobox', { name: '분류' }).selectOption(kind);
    await records.getByLabel('기록 검색').fill('Reliability');
    await expect(records.getByText('기록 1건')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const element of [item, records.getByRole('list').getByText(category, { exact: true })]) {
      await expect(element).toBeVisible();
      expect(await element.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      expect(await element.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(page.viewportSize()!.width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    await item.click();
    await expect(page.getByRole('dialog', { name: '경력 기록 수정' })).toBeVisible();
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

  test('추천 공고를 손으로 넘기고 검색을 닫으면 전체 목록으로 돌아간다', async ({ app, page, request }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    for (const company of ['가상서점', '가상문구점']) {
      await expect(await request.post('/api/jobs', { data: { company, title: '서비스 개발자', description: 'Kotlin 개발 경험' } })).toBeOK();
    }
    await app.open('#/jobs');
    const feature = page.getByRole('region', { name: '추천 공고' });
    const link = feature.getByRole('link', { name: '공고 보기' });
    await expect(link).toBeVisible();
    const first = await link.getAttribute('href');
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 255, y: 160 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 70, y: 160 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await touch.detach();
    await expect(link).not.toHaveAttribute('href', first!);
    await feature.getByRole('button', { name: '이전 추천 공고' }).click();
    await expect(link).toHaveAttribute('href', first!);

    const open = page.getByRole('button', { name: '검색 열기' });
    await open.click();
    const search = page.getByRole('searchbox', { name: '검색' });
    await expect(search).toBeFocused();
    await search.fill('서점');
    const cards = page.getByRole('list', { name: '공고 목록' }).getByRole('link');
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText('가상서점');
    await expect(feature).toBeHidden();
    await page.getByRole('button', { name: '검색 닫기' }).click();
    await expect(open).toBeFocused();
    await expect(cards).toHaveCount(2);
    await expect(feature).toBeVisible();
  });

  test('좁은 화면에서 공고 줄만 가로로 넘기고 화면 밖 카드의 공고를 연다', async ({ app, page, request }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    await app.addGeneralResume();
    for (const company of ['가상서점', '가상문구점', '가상상점', '가상마트']) {
      const result = await request.post('/api/jobs', {
        data: { company, title: '플랫폼 엔지니어', description: 'Kotlin 개발 경험' },
      });
      await expect(result).toBeOK();
    }
    await app.open('#/home');
    const row = page.getByRole('list', { name: '공고 목록' });
    const cards = row.getByRole('link');
    await expect(cards).toHaveCount(4);
    await expect(page.getByRole('region', { name: '추천 공고' })).toBeInViewport();
    await expect(page.getByRole('region', { name: '추천 공고' }).getByRole('button', { name: '다음 추천 공고' })).toBeInViewport();
    const filters = page.getByRole('button', { name: '필터', exact: true });
    await filters.click();
    await expect(page.getByRole('group', { name: '상태로 거르기' })).toBeVisible();
    await page.getByRole('button', { name: '일치율순' }).click();
    await filters.click();
    await row.scrollIntoViewIfNeeded();
    await expect(cards.first()).toBeInViewport();
    await expect(cards.last()).not.toBeInViewport();
    await cards.last().focus();
    await expect(cards.last()).toBeInViewport();
    await expect(cards.first()).not.toBeInViewport();
    expect(await row.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    const target = await cards.last().getAttribute('href');
    await page.keyboard.press('Enter');
    await expect(app.dialog).toBeVisible();
    expect(new URL(page.url()).hash).toBe(target);
  });

  test('공고 목록에서 바로 지원하고 긴 공고명의 버전 두 개를 작은 화면에서도 비교한다', async ({ app, page, request }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    const company = '가상상점';
    const title = 'PlatformEngineering'.repeat(4);
    const result = await request.post('/api/jobs', { data: { company, title, description: '플랫폼 운영' } });
    await expect(result).toBeOK();
    const { id } = await result.json();
    await app.addGeneralResume();
    for (const resume of await (await request.get('/api/resumes')).json()) {
      await expect(await request.put(`/api/jobs/${id}/documents/${resume.id}`, { data: {} })).toBeOK();
    }

    await app.open('#/home');
    const board = page.getByRole('list', { name: '공고 목록' });
    const apply = board.getByRole('button', { name: `${company} ${title} 지원`, exact: true });
    await apply.click();
    const saved = board.getByRole('link', { name: `${company} ${title} 지원 공고 보기`, exact: true });
    await expect(saved).toBeVisible();
    await page.reload();
    await expect(saved).toBeVisible();
    await expect(apply).toHaveCount(0);
    await expect(page.getByRole('region', { name: '추천 공고' })).toHaveCount(0);
    await saved.click();
    const preview = page.getByRole('region', { name: '편집본 미리보기' });
    await page.getByRole('button', { name: '이전 버전과 비교' }).click();
    await expect(preview.filter({ hasText: '김예시' })).toHaveCount(1);
    await expect(preview.filter({ hasText: '테스트 지원자' })).toHaveCount(1);
    await app.expectAccessible();
    const width = () => page.evaluate(() => document.documentElement.scrollWidth);
    expect(await width()).toBeLessThanOrEqual(320);
    await page.getByRole('link', { name: '지원 공고 목록' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: company })).toContainText('v2');
    await app.expectAccessible();
    expect(await width()).toBeLessThanOrEqual(320);
    const list = page.getByRole('list', { name: '지원 공고 목록' });
    for (const size of [320, 390, 900, 945]) {
      await page.setViewportSize({ width: size, height: 760 });
      expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    }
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
