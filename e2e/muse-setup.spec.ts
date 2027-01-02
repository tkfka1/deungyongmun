import { devices, type Page } from '@playwright/test';
import { type App, expect, test } from './fixtures';
import { approveMuse, signIn } from './muse';

test.use({ noProfile: true });

test('Muse 설정이 없을 때 신규 프로필 등록만 막고 기존 프로필은 홈으로 들어간다', async ({ app, page }) => {
  await app.useAgentMode();
  const state = async () => (await page.request.get('/api/profiles')).json();
  const before = await state();
  expect(before).toMatchObject({ museRequired: true, museAvailable: false, current: null });
  const posts: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/api/profiles')) posts.push(r.url());
  });
  await page.goto('/');
  await page.getByRole('button', { name: '프로필 추가' }).click();
  await expect(page.getByRole('alert')).toContainText('Muse 연결 설정이 필요합니다.');
  expect(posts).toEqual([]);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '나', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: '공고', exact: true })).toBeVisible();
  expect((await state()).profiles).toEqual(before.profiles);
});

async function enroll(app: App, pin?: string) {
  const { page } = app;
  await signIn(page);
  await page.goto('/');
  await page.getByRole('button', { name: '프로필 추가' }).click();
  await app.dialog.getByLabel('이름').fill('신규 지원자');
  await app.dialog.getByRole('radio', { name: '옥' }).click();
  if (pin) {
    await app.dialog.getByRole('switch', { name: /PIN으로 잠그기/ }).check({ force: true });
    await app.dialog.getByLabel('PIN 숫자 4자리').fill(pin);
  }
  const result = page.waitForResponse('**/api/profiles/enrollment');
  await app.dialog.getByRole('button', { name: 'Muse 연결하기' }).click();
  const response = await result;
  expect(response.status()).toBe(202);
  expect(response.request().postDataJSON()).toMatchObject({ name: '신규 지원자', color: 'jade' });
  const enrollment = await response.json();
  expect(enrollment).toMatchObject({ name: '신규 지원자', color: 'jade', issuer: new URL(page.url()).origin, copy: false });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(['Muse 연결']);
  await expect(page.getByLabel('MCP 서버 주소')).toHaveValue(enrollment.mcpUrl);
  await expect(page.getByRole('main')).toContainText('신규 지원자');
  await expect(page.getByRole('main')).toContainText(enrollment.id);
  await expect(page.getByRole('button', { name: /나중에 연결|공고 보기|포트폴리오 열기/ })).toHaveCount(0);
  const state = await (await page.request.get('/api/profiles')).json();
  expect(state).toMatchObject({ museRequired: true, museAvailable: true, current: null, enrollment });
  expect(state.profiles.map((p: { id: string }) => p.id)).toEqual(['default']);
  return enrollment.id as string;
}

async function createProfile(app: App) {
  const id = await enroll(app);
  await approveMuse(app.page, id, 'write');
  await expect(app.page.getByRole('heading', { level: 1 })).toHaveText(['Muse 연결 완료']);
  return id;
}

async function finish(page: Page, id: string, action: string, title: string) {
  const done = page.waitForResponse('**/api/onboarding/muse/finish');
  await page.getByText(action, { exact: true }).click();
  const response = await done;
  expect(response.status()).toBe(204);
  expect(response.request().method()).toBe('POST');
  expect(response.request().headers()['x-dym-profile']).toBe(id);
  expect(response.request().postDataJSON()).toEqual({});
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
}

test('승인 전 새로고침해도 연결 단계에 머무르고, 이름만 Muse인 앱을 거부하며 취소하면 프로필을 남기지 않는다', async ({ app, page }) => {
  const calls: string[] = [];
  page.on('request', (r) => {
    if (/^\/api\/(jobs|ai|career|resumes)(\/|$)/.test(new URL(r.url()).pathname)) calls.push(r.url());
  });
  const id = await enroll(app);
  const path = `/api/profiles/enrollment/${id}`;
  for (const url of ['/api/profiles', '/api/profiles/default/copy']) {
    expect((await page.request.post(url, { data: { name: '추가 시도' } })).status()).toBe(409);
  }
  await page.reload();
  await expect(page.getByRole('main')).toContainText(id);
  await approveMuse(page, id, 'impostor');
  const check = page.waitForResponse(`**${path}/finish`);
  await page.getByRole('button', { name: '연결 확인' }).click();
  expect((await check).status()).toBe(202);
  expect(await (await check).json()).toMatchObject({ connected: false });
  await expect(page.getByText(/아직 연결되지 않았습니다/)).toBeVisible();
  const cancel = page.waitForResponse(`**${path}`);
  await page.getByRole('button', { name: '만들기 취소' }).click();
  expect((await cancel).request().method()).toBe('DELETE');
  expect((await cancel).status()).toBe(204);
  await expect(page.getByRole('heading', { name: '누가 쓰나요?' })).toBeVisible();
  await expect(page.getByText('신규 지원자')).toHaveCount(0);
  const state = await (await page.request.get('/api/profiles')).json();
  expect(state.current).toBeNull();
  expect(state.enrollment).toBeFalsy();
  expect(state.profiles).toHaveLength(1);
  expect(calls).toEqual([]);
});

test('Muse에서 먼저 연결을 요청하고 새 프로필을 추가하면 같은 승인 요청으로 돌아간다', async ({ page }) => {
  await signIn(page);
  await approveMuse(
    page,
    {
      shared: true,
      async prepare(consent) {
        const request = new URL(consent.url()).searchParams.get('request');
        expect(request).toBeTruthy();
        await consent.getByRole('link', { name: '프로필 선택' }).click();
        await consent.getByRole('button', { name: '프로필 추가' }).click();
        const dialog = consent.getByRole('dialog');
        await dialog.getByLabel('이름').fill('Muse에서 시작');
        await dialog.getByRole('button', { name: 'Muse 연결하기' }).click();
        await expect(consent).toHaveURL((url) => url.pathname === '/oauth/consent' && url.searchParams.get('request') === request);
        await expect(consent.getByRole('main')).toContainText('Muse에서 시작');
        // 승인 화면으로 이동하면 Chromium이 이전 화면의 응답 본문을 버릴 수 있다.
        const state = await (await consent.request.get('/api/profiles')).json();
        expect(state.enrollment).toMatchObject({ name: 'Muse에서 시작', id: expect.any(String) });
        return state.enrollment.id;
      },
    },
    'read',
  );
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(['Muse 연결 완료']);
  await expect(page.getByRole('main')).toContainText('Muse에서 시작');
});

test.describe('휴대폰과 Muse 앱이 서로 다른 브라우저를 사용할 때', () => {
  const { viewport, isMobile, hasTouch, userAgent } = devices['Pixel 7']!;
  test.use({ viewport, isMobile, hasTouch, userAgent });

  for (const { title, shared, pin, preselected } of [
    { title: '공통 주소에서 만들던 프로필을 선택한다', shared: true },
    { title: '공통 주소에서 PIN을 확인한 뒤 만들던 프로필을 선택한다', shared: true, pin: '2468' },
    { title: '전용 주소로 로그인하면 해당 프로필만 바로 승인할 수 있다', pin: '2468' },
    { title: '다른 프로필이 열려 있어도 전용 주소의 프로필에만 연결한다', preselected: true },
  ]) {
    test(title, async ({ app, page, browser, baseURL }) => {
      const id = await enroll(app, pin);
      const server = await page.getByLabel('MCP 서버 주소').inputValue();
      const muse = await browser.newContext({ ...devices['Pixel 7'], baseURL });
      try {
        if (preselected) {
          await expect(await muse.request.post('/login', { form: { username: 'e2e', password: 'local-test-only' } })).toBeOK();
          await expect(await muse.request.post('/api/profiles/default/select', { data: {} })).toBeOK();
        }
        const token = await approveMuse(
          page,
          {
            shared,
            context: muse,
            async prepare(consent) {
              if (!preselected) {
                await expect(consent.getByRole('heading', { name: '등용문 로그인' })).toBeVisible();
                await expect(consent.getByText('신규 지원자')).toHaveCount(0);
                await consent.getByLabel('아이디').fill('e2e');
                await consent.getByLabel('비밀번호').fill('local-test-only');
                await consent.getByRole('button', { name: '로그인' }).click();
              }
              await expect(consent).toHaveURL(/\/oauth\/consent\?request=/);
              const resume = consent.getByRole('button', { name: '이어서 연결' });
              const approve = consent.getByRole('button', { name: '연결 승인' });
              await expect(shared ? resume : approve).toBeVisible();
              await expect(consent.getByRole('main')).toContainText('신규 지원자');
              if (!shared) {
                await expect(resume).toHaveCount(0);
                await expect(consent.getByRole('link', { name: /프로필 선택/ })).toHaveCount(0);
                await expect(consent.getByRole('main')).not.toContainText('프로필 ID default');
              }
              expect(await consent.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
              if (pin) {
                const field = consent.getByLabel('프로필 PIN');
                await field.fill('0000');
                await (shared ? resume : approve).click();
                await expect(consent.getByRole('main')).toContainText('PIN이 맞지 않습니다');
                if (shared) await expect(approve).toHaveCount(0);
                await field.fill(pin);
              }
              if (shared) await resume.click();
              await expect(approve).toBeVisible();
              await expect(consent.getByRole('main')).toContainText('신규 지원자');
              // Muse는 승인만 진행한다. 가입을 끝내는 권한은 처음 시작한 브라우저에 남는다.
              const other = await (await muse.request.get('/api/profiles')).json();
              expect(other.current).toBe(preselected ? 'default' : null);
              expect(other.enrollment).toBeUndefined();
              return id;
            },
          },
          'write',
        );
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(['Muse 연결 완료']);
        await expect(page.getByRole('main')).toContainText('읽기 및 수정');
        const phone = await (await page.request.get('/api/profiles')).json();
        expect(phone.current).toBe(id);
        expect(phone.profiles).toMatchObject([{ id: 'default' }, { id, name: '신규 지원자', color: 'jade', locked: !!pin }]);
        if (preselected) {
          const other = await (await muse.request.get('/api/mcp/oauth')).json();
          expect(other.grants).toHaveLength(0);
          expect(other.mcpUrl).not.toBe(server);
          const headers = { Authorization: `Bearer ${token}` };
          expect((await muse.request.get(server, { headers })).status()).toBe(405);
          expect((await muse.request.get(other.mcpUrl, { headers })).status()).toBe(401);
          expect((await muse.request.get('/mcp', { headers })).status()).toBe(401);
        }
      } finally {
        await muse.close();
      }
    });
  }
});

for (const write of [false, true]) {
  const permission = write ? '읽기 및 수정' : '읽기 전용';
  test(`Muse에서 ${permission} 권한으로 승인하고 코드를 교환하면 신규 프로필과 첫 요청을 확인할 수 있다`, async ({ app, page }) => {
    if (!write) await page.setViewportSize({ width: 320, height: 760 });
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const read = () => page.evaluate(() => navigator.clipboard.readText());
    const id = await enroll(app);
    const server = await page.getByLabel('MCP 서버 주소').inputValue();
    await expect(page.getByRole('link', { name: 'Muse 열기' })).toHaveAttribute('href', 'https://muse.ai/');
    await app.expectAccessible();
    if (!write) expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.getByRole('button', { name: '주소 복사' }).click();
    await expect.poll(read).toBe(server);

    const selected = page.waitForResponse((r) => r.url().endsWith(`/api/profiles/enrollment/${id}/finish`) && r.status() === 200);
    const grants = page.waitForRequest('**/api/mcp/oauth');
    await approveMuse(page, id, write ? 'write' : 'read');
    const response = await selected;
    expect(response.request().method()).toBe('POST');
    expect(response.request().postDataJSON()).toEqual({});
    expect(await response.json()).toMatchObject({ connected: true });
    expect((await grants).headers()['x-dym-profile']).toBe(id);
    expect((await (await page.request.get('/api/mcp/oauth')).json()).mcpUrl).toBe(server);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(['Muse 연결 완료']);
    await expect(page.getByRole('main')).toContainText(permission);
    const state = await (await page.request.get('/api/profiles')).json();
    expect(state).toMatchObject({ current: id, museSetup: 'pending' });
    expect(state.profiles).toHaveLength(2);
    expect(state.enrollment).toBeFalsy();
    const prompt = page.getByLabel('Muse에 붙여 넣을 첫 요청');
    for (const text of ['get_workspace', 'profileId', id]) expect(await prompt.inputValue()).toContain(text);
    if (write) await expect(prompt).toHaveValue(/승인한 내용만 save_portfolio_item/);
    else await expect(prompt).toHaveValue(/읽기 전용이니 저장하지/);
    await app.expectAccessible();
    if (!write) expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.getByRole('button', { name: '요청 복사' }).click();
    await expect.poll(read).toBe(await prompt.inputValue());
    if (write) await finish(page, id, '포트폴리오 열기', '포트폴리오');
    else await finish(page, id, '공고 보기', '공고');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: write ? '포트폴리오' : '공고', exact: true })).toBeVisible();
    await page.goto('/#/settings');
    await expect(page.getByLabel('OAuth 서버 주소')).toHaveValue(server);
  });
}

test('첫 기록은 분류에서 바로 추가하고, 설정을 다시 열어도 내용이 남는다', async ({ app, page }) => {
  const id = await createProfile(app);
  await finish(page, id, '공고 보기', '공고');
  await page.getByRole('button', { name: 'Muse로 공고 찾기' }).click();
  await expect(app.dialog.getByRole('textbox')).toHaveValue(new RegExp(id));
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: '포트폴리오 열기' }).click();
  await expect(page.getByRole('heading', { name: '첫 기록 추가' })).toBeVisible();
  await expect(page.getByText('내 경력 한눈에 보기')).toHaveCount(0);
  await page.getByRole('button', { name: '기본 정보 편집' }).click();
  await expect(app.dialog.getByLabel('이름', { exact: true })).toHaveValue('');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '프로젝트', exact: true }).click();
  await expect(app.dialog.getByLabel('분류', { exact: true })).toHaveValue('projects');
  await app.dialog.getByLabel('항목 이름').fill('시험 프로젝트');
  const save = page.waitForRequest('**/api/career/items');
  await app.dialog.getByRole('button', { name: '저장', exact: true }).click();
  expect((await save).headers()['x-dym-profile']).toBe(id);
  await expect(page.getByRole('button', { name: '시험 프로젝트', exact: true })).toBeVisible();
  await expect(page.getByText('첫 기록 추가')).toHaveCount(0);
  await page.getByRole('banner').getByRole('link', { name: '설정' }).click();
  await page.getByRole('button', { name: '처음 설정 다시 하기' }).click();
  await expect(page.getByRole('heading', { name: 'Muse 연결 완료', exact: true })).toBeVisible();
  await finish(page, id, '공고 보기', '공고');
  expect((await (await page.request.get('/api/career')).json()).items).toHaveLength(1);
  expect(await (await page.request.get('/api/resumes')).json()).toEqual([]);
});

test('새 프로필의 첫 공고가 외부에서 등록되면 창에 돌아와서 바로 확인한다', async ({ app, page }) => {
  const id = await createProfile(app);
  await finish(page, id, '공고 보기', '공고');
  await expect(page.getByRole('button', { name: 'Muse로 공고 찾기' })).toBeVisible();
  const created = await page.request.post('/api/jobs', { data: { company: '예시 회사', title: '인프라 엔지니어', description: '서버 운영' } });
  await expect(created).toBeOK();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('list', { name: '공고 목록' })).toContainText('인프라 엔지니어');
  await expect(page.getByRole('button', { name: 'Muse로 공고 찾기' })).toHaveCount(0);
  expect(await (await page.request.get('/api/resumes')).json()).toEqual([]);
});

test('이름이 같은 다른 프로필로 바뀌면 이전 탭의 경력 저장을 막는다', async ({ app, page }) => {
  const id = await createProfile(app);
  await finish(page, id, '공고 보기', '공고');
  await page.getByRole('link', { name: '포트폴리오 열기' }).click();
  await page.getByRole('button', { name: '경력', exact: true }).click();
  await app.dialog.getByLabel('항목 이름').fill('기존 탭에서 편집 중');
  await expect(await page.request.patch(`/api/profiles/${id}`, { data: { name: '이름 변경' } })).toBeOK();
  await expect(await page.request.patch('/api/profiles/default', { data: { name: '신규 지원자' } })).toBeOK();
  await expect(await page.request.post('/api/profiles/default/select', { data: {} })).toBeOK();
  const blocked = page.waitForResponse('**/api/career/items');
  await app.dialog.getByRole('button', { name: '저장', exact: true }).click();
  expect((await blocked).status()).toBe(409);
  await expect(page.getByRole('button', { name: '희망 조건과 경력' })).toBeVisible();
  expect((await (await page.request.get('/api/profiles')).json()).current).toBe('default');
  expect((await (await page.request.get('/api/career')).json()).items).toEqual([]);
});

test('경력이 없는 새 프로필에서 공고만 추가하면 빈 이력서를 남기지 않는다', async ({ app, page }) => {
  const id = await createProfile(app);
  await finish(page, id, '공고 보기', '공고');
  await page.getByRole('button', { name: '공고 추가', exact: true }).click();
  await app.dialog.getByLabel('회사명').fill('예시 회사');
  await app.dialog.getByLabel('공고명').fill('서비스 운영');
  await app.dialog.getByLabel('공고 본문').fill('Kubernetes 관리');
  await app.dialog.getByRole('button', { name: '공고 저장', exact: true }).click();
  await expect(page.getByRole('dialog', { name: /예시 회사/ })).toBeVisible();
  expect(await (await page.request.get('/api/resumes')).json()).toEqual([]);
});
