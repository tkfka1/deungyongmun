import { expect, test, type App } from './fixtures';

async function askForProposals(app: App) {
  await app.open();
  await app.item('b-paynote-1').click();
  await app.item('b-paynote-4').click();
  await expect(app.page.getByRole('heading', { name: '체크한 문장 2곳' })).toBeVisible();
  await app.chatInput.fill('체크한 곳을 더 간결하게 고쳐줘');
  await app.chatInput.press('Enter');
  await expect(app.page.locator('.hk-msg--user')).toContainText('체크한 곳을 더 간결하게 고쳐줘');
  await expect(app.page.locator('.hk-msg--assistant').last()).toContainText('체크한 두 문장을 짧게 다듬었습니다.');
  await expect(app.paper.locator('.dym-prop')).toHaveCount(2);
}

test.describe('AI 수정 제안', () => {
  test('요청하면 제안이 원문 비교로 표시되고 검토 배너가 뜬다', async ({ app, page }) => {
    await askForProposals(app);
    const banner = page.locator('.hk-banner--warning');
    await expect(banner).toContainText('AI 제안 2건 · 확인 필요 1건');
    await expect(page.locator('.dym-topnav__count')).toContainText('2');

    const risky = app.item('b-paynote-4');
    await expect(risky).toHaveClass(/dym-risky/);
    await expect(risky.locator('.dym-warn')).toContainText('확인 필요');
    await expect(risky.locator('ins')).not.toHaveCount(0);
    await expect(app.item('b-paynote-1').locator('.dym-warn')).toHaveCount(0);
  });

  test('보내는 동안 진행 중 표시가 나오고 보내기 버튼이 잠긴다', async ({ app, page }) => {
    await app.open();
    await app.chatInput.fill('약한 문장을 찾아줘');
    await app.chatInput.press('Enter');
    await expect(page.locator('.hk-msg[aria-busy="true"]')).toBeVisible();
    await expect(page.getByRole('button', { name: '보내기' })).toBeDisabled();
    await expect(page.locator('.hk-msg[aria-busy="true"]')).toHaveCount(0);
  });

  test('추천 요청 칩을 누르면 바로 보낸다', async ({ app, page }) => {
    await app.open();
    await page.getByRole('group', { name: '추천 요청' }).getByRole('button').first().click();
    await expect(page.locator('.hk-msg--user')).toHaveCount(1);
  });

  test('수락하면 이력서가 바뀌고 체크가 풀린다', async ({ app, page }) => {
    await askForProposals(app);
    await app.item('b-paynote-1').getByRole('button', { name: '수락', exact: true }).click();
    await expect(app.item('b-paynote-1')).toHaveText('Spring Boot·Kotlin 정산 시스템 개발과 운영');
    await expect(app.paper.locator('.dym-prop')).toHaveCount(1);
    await expect(page.getByRole('heading', { name: '체크한 문장 1곳' })).toBeVisible();
  });

  test('「확인 필요 없는 제안 모두 수락」은 확인 필요 제안을 남긴다', async ({ app, page }) => {
    await askForProposals(app);
    await page.getByRole('button', { name: '확인 필요 없는 제안 모두 수락' }).click();
    await expect(app.paper.locator('.dym-prop')).toHaveCount(1);
    await expect(app.item('b-paynote-4')).toHaveClass(/dym-prop/);
    await expect(page.getByRole('button', { name: '확인 필요 없는 제안 모두 수락' })).toBeDisabled();
  });

  test('고쳐서 수락은 대화상자에서 문장을 고친다', async ({ app }) => {
    await askForProposals(app);
    await app.item('b-paynote-4').getByRole('button', { name: '고쳐서 수락' }).click();
    await expect(app.dialog.getByRole('heading', { name: '고쳐서 수락' })).toBeVisible();
    await expect(app.dialog).toContainText('원래 문장: Kafka 도입해');
    await app.dialog.getByLabel('수락할 문장').fill('Kafka 도입으로 정산 누락 장애 월 3건 → 0건');
    await app.dialog.getByRole('button', { name: '이 문장으로 수락' }).click();
    await expect(app.dialog).toHaveCount(0);
    await expect(app.item('b-paynote-4')).toHaveText('Kafka 도입으로 정산 누락 장애 월 3건 → 0건');
  });

  test('고쳐서 수락을 취소하면 제안이 그대로 남는다', async ({ app, page }) => {
    await askForProposals(app);
    await app.item('b-paynote-4').getByRole('button', { name: '고쳐서 수락' }).click();
    await page.keyboard.press('Escape');
    await expect(app.dialog).toHaveCount(0);
    await expect(app.paper.locator('.dym-prop')).toHaveCount(2);
  });

  test('거절과 모두 거절', async ({ app, page }) => {
    await askForProposals(app);
    await app.item('b-paynote-1').getByRole('button', { name: '거절' }).click();
    await expect(app.paper.locator('.dym-prop')).toHaveCount(1);
    await expect(app.item('b-paynote-1')).toHaveText('Spring Boot + Kotlin 기반 정산 시스템 개발 및 운영');
    await page.getByRole('button', { name: '모두 거절' }).click();
    await expect(app.paper.locator('.dym-prop')).toHaveCount(0);
    await expect(page.locator('.hk-banner--warning')).toHaveCount(0);
  });

  test('AI 질문의 선택지를 누르면 답으로 보낸다', async ({ app, page }) => {
    await askForProposals(app);
    await page.getByRole('group', { name: '답 고르기' }).getByRole('button', { name: '네, 주도했습니다' }).click();
    await expect(page.locator('.hk-msg--user').last()).toContainText('답: 네, 주도했습니다');
  });

  test('새 대화는 확인을 받고 대화를 지운다', async ({ app, page }) => {
    await askForProposals(app);
    await page.getByRole('button', { name: '새 대화' }).click();
    await expect(app.dialog.getByRole('heading', { name: '새 대화를 시작할까요?' })).toBeVisible();
    await app.dialog.getByRole('button', { name: '취소' }).click();
    await expect(page.locator('.hk-msg--user')).toHaveCount(1);

    await page.getByRole('button', { name: '새 대화' }).click();
    await app.dialog.getByRole('button', { name: '대화 지우기' }).click();
    await expect(page.locator('.hk-msg--user')).toHaveCount(0);
    await expect(app.paper.locator('.dym-prop')).toHaveCount(0);
  });

  test('공고용 이력서는 원본을 복제하고 새로고침과 재진입에도 같은 작업본을 연다', async ({ app, page, request }) => {
    const [sample] = await (await request.get('/api/resumes')).json();
    const { data } = await (await request.get(`/api/resumes/${sample.id}`)).json();
    data.basics.name = '내 이름';
    const original = await (await request.post('/api/editor/resumes', { data: { title: '기본 이력서', data } })).json();
    const job = await (
      await request.post('/api/jobs', { data: { company: '예시페이', title: '백엔드 개발자', description: 'Kotlin, Spring Boot, Kafka 경험' } })
    ).json();
    await app.open(`#/jobs/${job.id}`);
    await page.getByRole('button', { name: '이 공고용 이력서 만들기' }).click();
    await expect(page).toHaveURL(/#\/resume\/[\w-]+$/);
    const tailoredUrl = page.url();
    const tailoredId = new URL(tailoredUrl).hash.split('/').at(-1);
    expect(tailoredId).not.toBe(original.id);
    const tailored = await (await request.get(`/api/resumes/${tailoredId}`)).json();
    expect(tailored.data).toEqual(data);
    expect((await (await request.get(`/api/resumes/${original.id}`)).json()).title).toBe('기본 이력서');
    await page.reload();
    await expect(page.locator('.hk-page-header__desc')).toContainText('예시페이');
    await expect(page.locator('.dym-context')).toContainText('공고: 예시페이');
    await page.getByRole('button', { name: '공고 선택 해제' }).click();
    await expect(page.locator('.dym-context')).not.toContainText('공고:');
    await app.open(`#/jobs/${job.id}`);
    await page.getByRole('button', { name: '이 공고용 이력서 열기' }).click();
    await expect(page).toHaveURL(tailoredUrl);
    await expect(page.locator('.dym-context')).toContainText('공고: 예시페이');
    expect(await (await request.get('/api/resumes')).json()).toHaveLength(3);
  });
});

test('채팅에서 선택한 모델을 요청에 전달한다', async ({ app, page }) => {
  await page.route('**/api/ai/providers/claude/models', (route) =>
    route.fulfill({ json: { current: 'auto', options: [{ id: 'sample-model', label: '샘플 모델' }], custom: false } }),
  );
  await app.open();
  await page.getByRole('button', { name: 'AI 모델: 기본 모델' }).click();
  await app.dialog.getByLabel('모델', { exact: true }).selectOption('sample-model');
  await app.dialog.getByRole('button', { name: '적용' }).click();
  await app.chatInput.fill('문장을 확인해 줘');
  const sent = page.waitForRequest((req) => req.url().endsWith('/chat') && req.method() === 'POST');
  await page.getByRole('button', { name: '보내기' }).click();
  expect((await sent).postDataJSON()).toMatchObject({ model: 'sample-model', providerId: 'claude' });
  await expect(page.locator('.hk-msg--assistant').last()).toBeVisible();
});
