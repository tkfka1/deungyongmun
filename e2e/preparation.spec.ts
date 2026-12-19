import { expect, test } from './fixtures';

test('공고에서 서류 네 종류를 검토하고 보관본 비교, 면접, 경력 변경 안내까지 확인한다', async ({ app, page }) => {
  const career = {
    name: '가상 서비스 배포 자동화',
    categoryId: 'projects',
    detail: '배포를 자동화해 평균 시간을 30분에서 8분으로 단축했습니다. 출처 개인 검토 자료',
    comment: '비공개 검증 링크',
  };
  await expect(await page.request.post('/api/career/items', { data: career })).toBeOK();
  const job = await (
    await page.request.post('/api/jobs', { data: { company: '가상 기업', title: '플랫폼 개발자', description: '배포 자동화와 장애 대응' } })
  ).json();
  const open = async () => app.open(`#/jobs/${job.id}`);
  await open();
  const panel = page.getByRole('region', { name: '지원 서류', exact: true });
  const click = (name: string) => panel.getByRole('button', { name, exact: true }).first().click();
  await click('서류 준비');
  for (const label of ['경력기술서', '포트폴리오', '자기소개서']) await panel.getByLabel(label, { exact: true }).check();
  await panel.getByLabel('문항 1').fill('지원 동기');
  await panel.getByLabel('최대 글자 수').fill('25');
  await click('문항 추가');
  await panel.getByLabel('문항 2').fill('성과 사례');
  await click('초안 만들기');
  await expect(panel.getByText('1번 답변이 25자를 넘습니다.')).toBeVisible();
  await expect(panel.getByText('1번과 2번에 같은 문장이 있습니다.')).toBeVisible();
  await panel.getByLabel('지원 동기 문장 1').fill('배포 환경 개선에 기여하고 싶습니다.');
  await expect(panel.getByText(/개인 검토 자료|비공개 검증 링크/)).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '새 문서 4건 저장' })).toBeEnabled();
  await page.setViewportSize({ width: 360, height: 800 });
  await expect.poll(() => app.dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await click('새 문서 4건 저장');
  await expect(panel.getByRole('button', { name: '제출 전 검사' })).toHaveCount(4);
  await click('제출 전 검사');
  await expect(panel.getByText(/편집본 PDF · 1쪽/)).toBeVisible();
  await click('제출본 보관');
  await expect(panel.getByText('보관한 제출본 1건')).toBeVisible();
  await click('보관본과 비교');
  await expect(panel.getByText(/삭제 0건 · 추가 0건/)).toBeVisible();
  await click('면접 연습');
  await expect(panel.getByRole('button', { name: '답변 점검' })).toBeVisible();
  await click('연습 종료');
  await panel.getByText('보관한 제출본 1건').click();
  await click('내용 확인');
  await expect.poll(() => app.dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('link', { name: '보관 PDF' }).click()]);
  expect(await download.failure()).toBeNull();
  const [item] = (await (await page.request.get('/api/career')).json()).items;
  await expect(await page.request.post(`/api/career/items/${item.id}`, { data: { ...career, detail: '배포와 복구 절차를 자동화했습니다.' } })).toBeOK();
  await page.reload();
  await expect(panel.getByText(/근거 변경/)).toHaveCount(4);
  await click('최신 기록으로 새 초안');
  await click('초안 만들기');
  await expect(panel.getByLabel(`${career.name} 문장 1`)).toHaveValue('배포와 복구 절차를 자동화했습니다.');
  await click('초안 버리기');
  await expect(panel.getByRole('button', { name: '제출 전 검사' })).toHaveCount(4);
});

test('포트폴리오의 구성 요소와 연결을 문서 안에서 수정하고 미리본다', async ({ page, app }) => {
  const saved = await page.request.post('/api/editor/resumes', {
    data: {
      title: '가상 구성도',
      data: {
        version: 1,
        basics: { name: '김예시', links: [] },
        sections: [{ id: 'projects', kind: 'projects', title: '주요 작업', entries: [{ id: 'p', title: '정산 서비스', bullets: [] }] }],
      },
    },
  });
  await expect(saved).toBeOK();
  const { id } = await saved.json();
  await app.open(`#/resume/edit/${id}`);
  await page.getByText('프로젝트 연결도 · 0건').click();
  await page.getByRole('button', { name: '연결선 추가' }).click();
  await page.getByLabel('시작', { exact: true }).fill('요청 대기열');
  await page.getByLabel('관계', { exact: true }).fill('비동기 처리');
  await page.getByLabel('도착', { exact: true }).fill('정산 작업자');
  await page.getByRole('button', { name: '변경 사항 저장' }).click();
  await app.toast('변경 사항을 저장했습니다.');
  await page.getByRole('link', { name: '다듬기', exact: true }).click();
  await expect(app.paper.locator('.connection')).toContainText('요청 대기열비동기 처리 →정산 작업자');
});

test('지원 서류 초안에 선택한 제공자와 모델을 보내고 잘못된 응답은 경력 원문으로 대체한다', async ({ app, page }) => {
  await expect(
    await page.request.post('/api/career/items', { data: { categoryId: 'experience', name: '가상 기업', detail: '배포 자동화 운영', comment: '' } }),
  ).toBeOK();
  const job = await (await page.request.post('/api/jobs', { data: { company: '가상 회사', title: '개발자', description: '배포 자동화' } })).json();
  await app.open(`#/jobs/${job.id}`);
  const panel = page.getByRole('region', { name: '지원 서류', exact: true });
  await panel.getByRole('button', { name: '서류 준비' }).click();
  await panel.getByLabel('작성 방식').selectOption('claude');
  await panel.getByLabel('AI 모델').selectOption('sonnet');
  const [req] = await Promise.all([page.waitForRequest((r) => r.url().endsWith('/preview')), panel.getByRole('button', { name: '초안 만들기' }).click()]);
  expect(req.postDataJSON()).toMatchObject({ providerId: 'claude', model: 'sonnet' });
  await expect(panel.getByText(/AI 응답을 사용할 수 없어/)).toBeVisible();
  await expect(panel.getByLabel('가상 기업 문장 1')).toHaveValue('배포 자동화 운영');
  await panel.getByRole('button', { name: '초안 버리기' }).click();
  await expect(panel.getByText('아직 연결된 지원 서류가 없습니다.')).toBeVisible();
});
