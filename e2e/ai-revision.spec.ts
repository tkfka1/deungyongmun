import { expect, test } from './fixtures';

test('교정한 제목을 원문과 비교하고 거절하거나 개별 수락할 수 있다', async ({ app, page }) => {
  await app.open();
  const start = page.getByRole('button', { name: '문서 전체 교정' });
  const title = app.paper.locator('[data-entry="e-recon"] .entry-title');
  await start.click();
  await expect(page.locator('.hk-msg--assistant').last()).toContainText('수정안 2건');
  await expect(title.locator('del')).toContainText('도구');
  await expect(title.locator('.dym-warn')).toContainText('제목 확인 필요');
  await title.getByRole('button', { name: '거절' }).click();
  await expect(title).toHaveText('사내 정산 대사 자동화 도구');
  await start.click();
  await expect(title.getByRole('button', { name: '거절' })).toBeVisible();
  await page.getByRole('button', { name: '확인 필요 없는 제안 모두 수락' }).click();
  await expect(app.item('b-recon-1')).toContainText('30분으로 단축');
  await expect(app.paper.locator('.dym-prop')).toHaveCount(1);
  await title.getByRole('button', { name: '수락', exact: true }).click();
  await expect(title).toHaveText('사내 정산 대사 자동화');
  await page.reload();
  await expect(title).toHaveText('사내 정산 대사 자동화');
  await expect(app.paper.locator('.dym-prop')).toHaveCount(0);
});

test('체크한 문장이 있으면 교정 범위가 다른 본문이나 제목으로 넓어지지 않는다', async ({ app, page }) => {
  await app.open();
  await app.item('b-recon-1').click();
  await expect(page.getByRole('heading', { name: '체크한 문장 1곳' })).toBeVisible();
  await expect(page.getByRole('button', { name: '문서 전체 교정' })).toHaveCount(0);
  await app.chatInput.fill('문서 전체의 문체를 자연스럽게 다듬어 줘');
  await app.chatInput.press('Enter');
  await expect(page.locator('.hk-msg--assistant').last()).toContainText('체크한 본문 1곳');
  await expect(app.paper.locator('.dym-prop')).toHaveCount(1);
  await expect(app.item('b-recon-1')).toHaveClass(/dym-prop/);
  await expect(app.paper.locator('.entry-title.dym-prop')).toHaveCount(0);
});
