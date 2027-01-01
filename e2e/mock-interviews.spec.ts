import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { MockAnswer, MockInterview } from '../src/shared/mockInterview';
import { expect, test } from './fixtures';
import { approveMuse, signIn } from './muse';

test.use({ noProfile: true });

test('Muse에서 모의면접을 저장하면 평가와 질문별 기록이 새로고침 후에도 남는다', async ({ app, page }) => {
  await signIn(page);
  await page.goto('/');
  await page.getByRole('button', { name: '프로필 추가' }).click();
  await app.dialog.getByLabel('이름').fill('면접 연습');
  const enrollment = page.waitForResponse('**/api/profiles/enrollment');
  await app.dialog.getByRole('button', { name: 'Muse 연결하기' }).click();
  const { id: profileId } = await (await enrollment).json();
  await expect(page.getByRole('heading', { name: 'Muse 연결', exact: true })).toBeVisible();
  const token = await approveMuse(page, profileId, 'write');
  await page.getByText('공고 보기', { exact: true }).click();
  await expect(page.getByRole('heading', { name: '공고', exact: true, level: 1 })).toBeVisible();

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await app.open('#/interviews');
  await expect(page.getByRole('heading', { name: '모의면접', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: '새 모의면접' }).click();
  await app.dialog.getByLabel('면접 유형').selectOption({ label: '기술' });
  await app.dialog.getByLabel('질문 수').selectOption('3');
  const focus = '서비스 장애를 진단하고 복구한 경험';
  await app.dialog.getByLabel('연습할 내용').fill(focus);
  const created = page.waitForResponse((r) => r.url().endsWith('/api/mock-interviews') && r.request().method() === 'POST');
  await app.dialog.getByRole('button', { name: '면접 준비하기' }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect(response.request().headers()['x-dym-profile']).toBe(profileId);
  const pending: MockInterview = await response.json();
  expect(pending).toMatchObject({ status: 'pending', kind: '기술', questionCount: 3, focus, score: null });
  const { id } = pending;
  await expect(page).toHaveURL(new URL(`/#/interviews/${id}`, page.url()).href);
  await page.getByRole('button', { name: '요청 복사' }).click();
  const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
  for (const text of ['get_workspace', profileId, 'get_mock_interview', id, 'save_mock_interview']) await expect.poll(readClipboard).toContain(text);

  const answers: MockAnswer[] = [
    {
      question: '처음 어떤 징후를 발견했나요?',
      answer: '배포 직후 주문 요청의 응답 시간이 늘었습니다.',
      feedback: '배포와 지연이 발생한 순서를 설명했습니다.',
      suggestion: '평소 응답 시간과 얼마나 달랐는지 덧붙여 보세요.',
      scores: { relevance: 20, evidence: 15, reasoning: 18, clarity: 20 },
    },
    {
      question: '어떻게 원인을 좁혔나요?',
      answer: '변경된 쿼리의 실행 계획을 이전 버전과 비교했습니다.',
      feedback: '비교 기준을 제시했습니다.',
      suggestion: '실행 계획에서 어떤 차이를 발견했는지 설명해 보세요.',
      scores: { relevance: 22, evidence: 20, reasoning: 21, clarity: 22 },
    },
    {
      question: '복구 여부는 어떻게 판단했나요?',
      answer: '배포를 되돌린 후 응답 시간과 오류율이 이전 수준으로 돌아왔는지 확인했습니다.',
      feedback: '복구를 판단한 두 가지 지표가 분명합니다.',
      suggestion: '얼마 동안 지켜봤는지도 알려 주세요.',
      scores: { relevance: 24, evidence: 20, reasoning: 20, clarity: 22 },
    },
  ];
  const summary = '문제 발견부터 복구 확인까지 순서대로 설명했습니다.';
  const strengths = ['원인을 좁히는 과정이 명확합니다.'];
  const improvements = ['응답 시간의 변화 폭을 수치로 말해 보세요.'];
  const agent = new Client({ name: 'muse-interview-e2e', version: '1' });
  await agent.connect(new StreamableHTTPClientTransport(new URL('/mcp', page.url()), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  try {
    const interview = await agent.callTool({ name: 'get_mock_interview', arguments: { id } });
    expect(interview.isError).toBeFalsy();
    expect(JSON.stringify(interview.content)).toContain(focus);
    const saved = await agent.callTool({ name: 'save_mock_interview', arguments: { id, confirmed: true, summary, strengths, improvements, answers } });
    expect(saved.isError).toBeFalsy();
  } finally {
    await agent.close();
  }
  await page.getByRole('button', { name: '새로고침' }).click();
  const main = page.getByRole('main');
  // 질문별 점수 73, 85, 86의 평균을 반올림한다.
  await expect(main).toContainText('81점');
  for (const text of [summary, ...strengths, ...improvements, answers[0].question, answers[0].answer, answers[0].feedback, answers[0].suggestion]) {
    await expect(main).toContainText(text);
  }
  await page.reload();
  await expect(main).toContainText(summary);
  await expect(main).toContainText('81점');
  const detail = await page.request.get(`/api/mock-interviews/${id}`);
  expect(await detail.json()).toMatchObject({ id, status: 'completed', score: 81, answers });
});

test('공고와 지원 기록에서 면접 대상을 선택하고 대기 중인 요청을 취소한다', async ({ app, page }) => {
  await app.useAgentMode();
  await page.request.post('/api/profiles/default/select', { data: {} });
  const job = await (
    await page.request.post('/api/jobs', { data: { company: '예시 상점', title: '서비스 운영 엔지니어', description: '배포 및 모니터링 경험' } })
  ).json();
  await app.open('#/jobs/' + job.id);
  await app.dialog.getByRole('link', { name: '모의면접' }).click();
  await expect(app.dialog.getByLabel('면접 대상')).toHaveValue('j' + job.id);
  await app.dialog.getByRole('button', { name: '면접 준비하기' }).click();
  await expect(page.getByRole('heading', { name: '예시 상점 · 서비스 운영 엔지니어' })).toBeVisible();
  await page.getByRole('button', { name: '면접 기록 삭제' }).click();
  await app.dialog.getByRole('button', { name: '면접 기록 삭제' }).click();
  await expect(page.getByRole('button', { name: '새 모의면접' })).toBeVisible();
  await app.open('#/jobs/' + job.id);
  await app.dialog.getByRole('button', { name: '지원', exact: true }).click();
  await app.dialog.getByRole('link', { name: '지원 공고 보기' }).click();
  await expect(page).toHaveURL(/#\/tracker\/[\w-]+$/);
  const applicationId = page.url().split('/').at(-1)!;
  await page.getByRole('main').getByRole('link', { name: '모의면접' }).click();
  await expect(app.dialog.getByLabel('면접 대상')).toHaveValue('a' + applicationId);
  await app.dialog.getByRole('button', { name: '면접 준비하기' }).click();
  await expect(page.getByRole('link', { name: '지원 기록 보기' })).toHaveAttribute('href', '#/tracker/' + applicationId);
  await expect(page.getByRole('link', { name: '공고 보기' })).toHaveAttribute('href', '#/jobs/' + job.id);
  const saved = await (await page.request.get('/api/mock-interviews')).json();
  expect(saved).toMatchObject([{ jobId: job.id, applicationId, status: 'pending' }]);
  await page.getByRole('link', { name: '모의면접 목록' }).click();
  await page.getByRole('searchbox', { name: '면접 기록 검색' }).fill('운영');
  await expect(page.getByRole('link', { name: /예시 상점/ })).toBeVisible();
  await page.getByLabel('면접 상태').selectOption('completed');
  await expect(page.getByText('조건에 맞는 면접이 없습니다.')).toBeVisible();
});
