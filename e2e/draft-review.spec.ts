import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { extractText } from 'unpdf';
import { readFileSync } from 'node:fs';
async function prepare(page: Page) {
  const item = { categoryId: 'projects', name: '가상 주문 서비스', detail: '배포 시간을 10분에서 5분으로 줄였습니다. 출처 내부 검토본', comment: '개인 메모' };
  await expect(await page.request.post('/api/career/items', { data: item })).toBeOK();
  const job = await (await page.request.post('/api/jobs', { data: { company: '예시 회사', title: '서버 개발자', description: '배포 자동화와 운영' } })).json();
  const panel = page.getByRole('region', { name: '지원 서류', exact: true });
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const open = () => page.goto(`/#/jobs/${job.id}`);
  await open();
  await button('서류 준비').click();
  return { button, panel, job, item, open };
}

test('저장 전 여러 서류 PDF와 수정본을 확인하고 임시 저장 후 같은 공고에서 이어 쓴다', async ({ app, page }) => {
  const { button, panel, job } = await prepare(page);
  await panel.getByLabel('경력기술서', { exact: true }).check();
  await button('초안 만들기').click();
  await button('PDF 분량 확인').click();
  await expect(panel.getByRole('button', { name: /경력기술서.*1쪽/ })).toBeVisible();
  await expect(panel.getByRole('link', { name: 'PDF 열기' })).toHaveAttribute('href', /^blob:/);
  const edit = panel.getByLabel('가상 주문 서비스 문장 1');
  const text = '승인 과정을 자동화해 배포 시간을 5분으로 줄였습니다.';
  await edit.fill(text);
  await expect(panel.getByRole('link', { name: 'PDF 열기' })).toHaveCount(0);
  await button('변경된 PDF 재검사').click();
  const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('link', { name: '초안 PDF 받기' }).click()]);
  const data = await extractText(new Uint8Array(readFileSync(await download.path())));
  expect(data.text.join('').replace(/\s/g, '')).toContain(text.replace(/\s/g, ''));
  expect(data.text.join('')).not.toMatch(/검토본|개인 메모/);
  await page.getByRole('button', { name: '공고 닫기' }).click();
  await page.getByRole('button', { name: '취소', exact: true }).click();
  await expect(edit).toHaveValue(text);
  await button('임시 저장').click();
  await expect(panel.getByText('임시 저장됨', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '공고 닫기' }).click();
  const row = page.getByRole('list', { name: '공고 목록' }).getByRole('link', { name: /임시 초안/ });
  await row.click();
  await page.reload();
  await button('이어서 작성').click();
  await expect(edit).toHaveValue(text);
  await expect(panel.getByRole('button', { name: '새 문서 2건 저장' })).toBeEnabled();
  const docs = () => page.request.get(`/api/jobs/${job.id}`).then((r) => r.json());
  expect((await docs()).documents.length).toBe(0);
  await button('새 문서 2건 저장').click();
  await expect(button('제출 전 검사')).toHaveCount(2);
  expect((await docs()).documents.length).toBe(2);
  await expect(panel.getByText(/임시 초안/)).toHaveCount(0);
  await app.page.reload();
  await expect(button('제출 전 검사')).toHaveCount(2);
  await expect(button('이어서 작성')).toHaveCount(0);
});

test('모바일에서 작성 중인 빈 답변을 저장하고 변경된 근거와 임시 초안 삭제를 확인한다', async ({ app, page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const { button, panel, job, item } = await prepare(page);
  await panel.getByLabel('자기소개서', { exact: true }).check();
  await panel.getByLabel('문항 1').fill('지원 동기');
  await button('초안 만들기').click();
  await panel.getByLabel('지원 동기 문장 1').fill('');
  const pdfKinds: string[] = [];
  page.on('request', (req) => {
    if (req.url().endsWith('/pdf') && req.method() === 'POST') pdfKinds.push(req.postDataJSON().kind);
  });
  await button('PDF 분량 확인').click();
  await expect(panel.getByRole('button', { name: /이력서.*1쪽/ })).toBeVisible();
  await expect(panel.getByText(/자기소개서의 입력 내용을/)).toBeVisible();
  await expect(panel.getByRole('button', { name: /변경된 PDF 재검사/ })).toHaveCount(0);
  expect(pdfKinds).toEqual(['resume']);
  await button('임시 저장').click();
  await expect(panel.getByText('임시 저장됨', { exact: true })).toBeVisible();
  await page.reload();
  await button('이어서 작성').click();
  await expect(panel.getByLabel('지원 동기 문장 1')).toHaveValue('');
  await expect(button('새 문서 2건 저장')).toBeDisabled();
  await expect.poll(() => app.dialog.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThan(2);
  const [source] = (await (await page.request.get('/api/career')).json()).items;
  await expect(await page.request.post(`/api/career/items/${source.id}`, { data: { ...item, detail: '서비스 운영 경험을 갱신했습니다.' } })).toBeOK();
  await page.reload();
  await button('이전 초안 보기').click();
  await expect(panel.getByText(/이전 초안은 참고용/)).toBeVisible();
  await expect(button('새 문서 2건 저장')).toBeDisabled();
  await button('다시 구성').click();
  await expect(panel.getByLabel('문항 1')).toHaveValue('지원 동기');
  await button('닫기').click();
  await button('임시 초안 삭제').click();
  await page.locator('dialog.hk-dialog[open]').getByRole('button', { name: '임시 초안 삭제' }).click();
  await expect(button('이전 초안 보기')).toHaveCount(0);
  expect(await (await page.request.get(`/api/preparation/${job.id}/checkpoint`)).json()).toBeNull();
});

test('두 창에서 같은 임시 초안을 고치면 먼저 저장한 변경을 보호하고 다른 창의 입력도 유지한다', async ({ app, page }) => {
  const { button, panel, job } = await prepare(page);
  const field = '가상 주문 서비스 문장 1';
  const original = '주문 서비스의 배포 절차를 정리했습니다.';
  const latest = '배포 승인 과정을 자동화해 대기 시간을 줄였습니다.';
  const unsaved = '배포 전 주문 처리 흐름을 검증했습니다.';
  await button('초안 만들기').click();
  await panel.getByLabel(field).fill(original);
  await button('임시 저장').click();
  await expect(panel.getByText('임시 저장됨', { exact: true })).toBeVisible();

  const other = await app.page.context().newPage();
  const otherPanel = other.getByRole('region', { name: '지원 서류', exact: true });
  const otherButton = (name: string) => otherPanel.getByRole('button', { name, exact: true });
  const otherEdit = otherPanel.getByLabel(field);
  await Promise.all([other.goto(page.url()), page.reload()]);
  await button('이어서 작성').click();
  await otherButton('이어서 작성').click();
  await expect(panel.getByLabel(field)).toHaveValue(original);
  await expect(otherEdit).toHaveValue(original);

  await otherEdit.fill(unsaved);
  await panel.getByLabel(field).fill(latest);
  await button('임시 저장').click();
  await expect(panel.getByText('임시 저장됨', { exact: true })).toBeVisible();
  const conflict = other.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/api/preparation/${job.id}/checkpoint`));
  await otherButton('임시 저장').click();
  expect((await conflict).status()).toBe(409);
  await expect(otherPanel.getByRole('alert')).toContainText('최신 초안을 다시 확인해 주세요.');
  await expect(otherPanel.getByText('저장하지 않은 변경이 있습니다.')).toBeVisible();
  await expect(otherEdit).toHaveValue(unsaved);

  await otherButton('닫기').click();
  await other.getByRole('button', { name: '변경 내용 버리기', exact: true }).click();
  await otherButton('이어서 작성').click();
  await expect(otherEdit).toHaveValue(latest);
  await expect(otherPanel.getByText('임시 저장됨', { exact: true })).toBeVisible();
  await other.close();
});

test('미리보기가 만료되어도 같은 저장본에서 PDF 검사와 편집 및 문서 저장을 계속한다', async ({ page, app }) => {
  const { button, panel, job } = await prepare(page);
  const base = `/api/preparation/${job.id}/`;
  const field = panel.getByLabel('가상 주문 서비스 문장 1');
  const waitToken = async (action: string) => {
    const response = await page.waitForResponse((r) => r.url().endsWith(base + action) && r.request().method() === 'POST');
    const body = await response.json();
    return (body.preview ?? body).token as string;
  };
  const expire = async (token: string) => {
    expect((await page.request.delete(`${base}preview/${token}`)).status()).toBe(204);
  };
  const [first] = await Promise.all([waitToken('preview'), button('초안 만들기').click()]);
  await button('임시 저장').click();
  await expect(panel.getByText('임시 저장됨', { exact: true })).toBeVisible();
  await expire(first);
  const text = '장애 재발을 막기 위해 배포 절차를 개선했습니다.';
  await field.fill(text);
  const [second] = await Promise.all([waitToken('restore'), button('PDF 분량 확인').click()]);
  await expect(panel.getByRole('link', { name: 'PDF 열기' })).toBeVisible();
  await expect(field).toHaveValue(text);
  await expire(second);
  await button('임시 저장 후 닫기').click();
  await expect(button('이어서 작성')).toBeVisible();
  const [third] = await Promise.all([waitToken('restore'), button('이어서 작성').click()]);
  await expect(field).toHaveValue(text);
  await expire(third);
  const final = '장애 재발을 막기 위해 배포 검증 단계를 자동화했습니다.';
  await field.fill(final);
  await button('새 문서 1건 저장').click();
  await expect(button('제출 전 검사')).toHaveCount(1);
  const { documents } = await (await app.page.request.get(`/api/jobs/${job.id}`)).json();
  const doc = await (await page.request.get(`/api/resumes/${documents[0].id}`)).json();
  expect(JSON.stringify(doc.data)).toContain(final);
  expect(await (await page.request.get(`${base}checkpoint`)).json()).toBeNull();
});

test('뒤로 가기와 포트폴리오 이동을 취소하면 작성하던 초안과 방문 기록이 남는다', async ({ page, app }) => {
  await app.open('#/jobs');
  const { button, panel } = await prepare(page);
  const url = page.url();
  await button('초안 만들기').click();
  const input = panel.getByLabel('가상 주문 서비스 문장 1');
  const text = '배포 시 검증 단계를 자동화했습니다.';
  await input.fill(text);
  const cancel = async () => {
    const dialog = page.getByRole('dialog', { name: '저장하지 않은 서류 내용이 있습니다.' });
    await dialog.getByRole('button', { name: '취소', exact: true }).click();
    await expect(page).toHaveURL(url);
    await expect(input).toHaveValue(text);
  };
  await page.goBack();
  await cancel();
  await page.getByRole('link', { name: '포트폴리오 보완하기' }).click();
  await cancel();
  await page.goBack();
  await page.getByRole('button', { name: '저장하지 않고 나가기' }).click();
  await expect(page).toHaveURL(/#\/jobs$/);
  await expect(app.dialog).toHaveCount(0);
});
