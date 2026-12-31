import { type App, expect, test } from './fixtures';
import { approveMuse } from './muse';

test.use({ noProfile: true });
test.beforeEach(async ({ app }) => {
  await app.useAgentMode();
});

// 새 프로필은 Muse 승인으로만 생긴다(가입 흐름은 muse-setup.spec.ts). 여기서는 처음 설정 중인 프로필에서 시작한다.
async function open(app: App, mode: 'read' | 'write' | 'offline' = 'write', muse = false) {
  const { page } = app;
  await expect(await page.request.post(`/__e2e/reset?agent=1&existing=1${muse ? '&muse=1' : ''}`)).toBeOK();
  if (muse) await expect(await page.request.post('/login', { form: { username: 'e2e', password: 'local-test-only' } })).toBeOK();
  const id = 'existing';
  await expect(await page.request.post(`/api/profiles/${id}/select`, { data: {} })).toBeOK();
  if (mode !== 'offline') {
    await page.route('**/api/mcp/oauth', (route) =>
      route.fulfill({
        json: {
          issuer: 'https://dym.example.org',
          grants: [{ id: 'approved', muse: true, name: 'Muse', write: mode === 'write', createdAt: '2026-01-01T00:00:00Z' }],
        },
      }),
    );
  }
  await app.open('#/home');
  if (mode === 'offline') {
    await page.getByRole('button', { name: '공고 보기' }).click();
    await page.getByRole('link', { name: '포트폴리오 열기' }).click();
  } else {
    const prompt = await page.getByLabel('Muse에 붙여 넣을 첫 요청').inputValue();
    expect(prompt).toContain('get_career_interview');
    expect(prompt.includes('save_career_interview')).toBe(mode === 'write');
    await page.getByRole('button', { name: '포트폴리오 열기' }).click();
  }
  const panel = page.getByRole('region', { name: '경력 인터뷰' });
  await expect(panel).toContainText('어떤 직무');
  const state = async () => (await page.request.get('/api/career/intake')).json();
  return { panel, state, id };
}

test('희망 조건과 건너뛴 주제를 이어서 읽고, 신입은 프로젝트부터 보완한다', async ({ app, page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const { panel, state, id } = await open(app);
  await app.expectAccessible();
  await panel.getByRole('button', { name: '희망 조건 입력' }).click();
  await app.dialog.getByLabel('희망 직무').fill('웹 개발자');
  await app.dialog.getByLabel('희망 근무지').fill('서울');
  await app.dialog.getByLabel('신입·경력').selectOption('entry');
  await app.expectAccessible();
  const update = page.waitForRequest((r) => r.url().endsWith('/api/career/intake') && r.method() === 'PUT');
  await app.dialog.getByRole('button', { name: '저장', exact: true }).click();
  expect((await update).headers()['x-dym-profile']).toBe(id);
  await expect(panel).toContainText('웹 개발자 · 서울 · 신입');
  await panel.getByRole('button', { name: '프로젝트 추가' }).click();
  await expect(app.dialog.getByLabel('분류', { exact: true })).toHaveValue('projects');
  await app.dialog.getByLabel('항목 이름').fill('검색 기능 개선');
  await app.dialog.getByRole('button', { name: '저장', exact: true }).click();
  await expect(panel.getByRole('heading')).toContainText('검색 기능 개선');
  await panel.getByRole('button', { name: '기록 보완' }).click();
  await expect(app.dialog.getByLabel('항목 이름')).toHaveValue('검색 기능 개선');
  await app.dialog.getByLabel('세부 내용').fill('색인을 추가해 조회 시간을 단축했습니다.');
  await app.dialog.getByRole('button', { name: '저장', exact: true }).click();
  await expect(panel).toContainText('사용한 기술');
  await panel.getByRole('button', { name: '건너뛰기' }).click();
  await expect(panel).toContainText('학교');
  await page.reload();
  await expect(panel).toContainText('학교');
  expect((await state()).skipped).toEqual(['skills']);
  await panel.getByRole('button', { name: '건너뛴 질문 다시 보기' }).click();
  await expect(panel).toContainText('사용한 기술');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect((await (await page.request.get('/api/career')).json()).items).toHaveLength(1);
  expect(await (await page.request.get('/api/resumes')).json()).toEqual([]);
});

test('Muse에서 기록을 채우고 돌아오면 질문을 갱신하고 공고 검색 요청에 저장한 조건을 활용한다', async ({ app, page }) => {
  const { panel, state, id } = await open(app);
  await panel.getByRole('button', { name: 'Muse로 시작하기' }).click();
  const field = app.dialog.getByRole('textbox');
  const first = await field.inputValue();
  for (const name of [id, 'get_career_interview', 'save_career_interview', 'save_portfolio_item', '한 번에 하나씩', '승인']) expect(first).toContain(name);
  await page.keyboard.press('Escape');
  await expect(
    await page.request.put('/api/career/intake', {
      data: {
        expectedRevision: (await state()).revision,
        role: '운영 담당자',
        location: '부산',
        level: 'experienced',
        skipped: ['projects', 'education', 'certifications'],
      },
    }),
  ).toBeOK();
  const add = async (categoryId: string, name: string) => {
    await expect(await page.request.post('/api/career/items', { data: { categoryId, name, detail: '테스트용 업무 기록', comment: '개인 메모' } })).toBeOK();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  };
  await add('experience', '예시 회사');
  await expect(panel).toContainText('사용한 기술');
  await expect(panel).toContainText('운영 담당자 · 부산 · 경력');
  await panel.getByRole('button', { name: 'Muse로 이어가기' }).click();
  await expect(field).toHaveValue(/get_career_interview/);
  await page.keyboard.press('Escape');
  await add('skills', '테스트 기술');
  await panel.getByRole('button', { name: 'Muse로 공고 찾기' }).click();
  const search = await field.inputValue();
  for (const name of ['get_career_interview', 'get_career', 'screen_job', 'register_job']) expect(search).toContain(name);
  expect(search).not.toMatch(/부산|운영 담당자|예시 회사|개인 메모/);
  await page.keyboard.press('Escape');
  await panel.getByRole('button', { name: 'Muse로 경력 메모 정리' }).click();
  await expect(field).toHaveValue(/add_career_memo/);
  await page.keyboard.press('Escape');
  expect((await state()).next).toBeNull();
  await expect(page.getByRole('heading', { name: '내 경력 한눈에 보기' })).toBeVisible();
});

test('수정 중 외부에서 바뀐 조건은 덮어쓰지 않으며, 읽기 권한의 Muse 요청은 저장을 지시하지 않는다', async ({ app, page }) => {
  const { panel, state } = await open(app, 'read');
  await panel.getByRole('button', { name: 'Muse로 시작하기' }).click();
  const prompt = await app.dialog.getByRole('textbox').inputValue();
  expect(prompt).toContain('읽기 전용');
  expect(prompt).not.toMatch(/save_career_interview|save_portfolio_item/);
  await page.keyboard.press('Escape');
  await panel.getByRole('button', { name: '희망 조건 입력' }).click();
  await app.dialog.getByLabel('희망 직무').fill('수정 전');
  await expect(await page.request.put('/api/career/intake', { data: { expectedRevision: (await state()).revision, role: '다른 탭에서 저장' } })).toBeOK();
  await app.dialog.getByRole('button', { name: '저장', exact: true }).click();
  await expect(app.dialog.getByRole('alert')).toContainText('다시 확인');
  await expect(app.dialog.getByLabel('희망 직무')).toHaveValue('수정 전');
  await app.dialog.getByRole('button', { name: '취소하고 새로고침' }).click();
  await expect(panel).toContainText('다른 탭에서 저장');
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await panel.getByRole('button', { name: '희망 조건 수정' }).click();
  await expect(app.dialog.getByLabel('희망 직무')).toHaveValue('다른 탭에서 저장');
});

test('연결을 미룬 뒤 직접 조건을 입력하거나 Muse 설정으로 돌아갈 수 있다', async ({ app, page }) => {
  const { panel } = await open(app, 'offline');
  await panel.getByRole('button', { name: '건너뛰기' }).click();
  await expect(panel).toContainText('어느 지역');
  await panel.getByRole('button', { name: 'Muse 연결' }).click();
  await expect(page.getByRole('heading', { name: 'Muse 연결' })).toBeVisible();
  await page.getByRole('button', { name: '공고 보기' }).click();
  await page.getByRole('link', { name: '포트폴리오 열기' }).click();
  await expect(panel).toContainText('어느 지역');
});

async function copyWithMuse(app: App, sourceId: string, name: string) {
  const { page } = app;
  // API로만 가입한다. 열린 화면이 같은 가입을 확인하다 끝난 뒤 410을 받지 않도록 빈 페이지로 옮긴다.
  await page.goto('about:blank');
  await expect(await page.request.post('/api/profiles/leave', { data: {} })).toBeOK();
  const started = await page.request.post('/api/profiles/enrollment', { data: { name, sourceId } });
  expect(started.status()).toBe(202);
  const { id } = await started.json();
  await approveMuse(page, id, 'read');
  const finished = await page.request.post(`/api/profiles/enrollment/${id}/finish`, { data: {} });
  expect(await finished.json()).toEqual({ connected: true });
  return id as string;
}

test('복사본은 공고 홈으로 바로 들어가고 희망 조건은 원본과 따로 편집한다', async ({ app, page }) => {
  const { id, state } = await open(app, 'offline', true);
  await expect(await page.request.put('/api/career/intake', { data: { expectedRevision: (await state()).revision, role: '개발자' } })).toBeOK();
  // 연결 없는 복사는 막힌다. 복사본도 Muse 승인으로만 생긴다(muse-setup.spec.ts, mcp-integration.test.ts).
  expect((await page.request.post(`/api/profiles/${id}/copy`, { data: { name: '연습용 사본' } })).status()).toBe(409);
  const clone = await copyWithMuse(app, id, '연습용 사본');
  await expect(await page.request.post(`/api/profiles/${clone}/select`, { data: {} })).toBeOK();
  await app.open('#/home');
  await expect(page.getByRole('heading', { level: 1, name: '공고', exact: true })).toBeVisible();
  await app.nav('포트폴리오');
  const panel = page.getByRole('region', { name: '경력 인터뷰' });
  const toggle = page.getByRole('button', { name: '희망 조건과 경력' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(panel).toHaveCount(0);
  await toggle.click();
  await expect(panel).toContainText('개발자');
  await panel.getByRole('button', { name: '희망 조건 수정' }).click();
  await app.dialog.getByLabel('희망 직무').fill('기획자');
  await app.dialog.getByRole('button', { name: '저장', exact: true }).click();
  await expect(panel).toContainText('기획자');
  await toggle.click();
  await expect(panel).toHaveCount(0);
  await expect(await page.request.post(`/api/profiles/${id}/select`, { data: {} })).toBeOK();
  expect((await state()).role).toBe('개발자');
});
