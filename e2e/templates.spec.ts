import { extractText } from 'unpdf';
import { expect, test } from './fixtures';

test.describe('이력서 레이아웃', () => {
  test('레이아웃을 고르면 미리보기와 저장된 이력서가 바뀌고, 체크는 그대로 된다', async ({ app, page, request }) => {
    await app.open();
    await expect(app.paper.locator('body')).toHaveAttribute('data-template', 'classic');
    await page.getByRole('button', { name: '레이아웃' }).click();
    const dialog = page.locator('dialog.dym-templates[open]');
    await expect(dialog.getByRole('button')).toHaveCount(7); // 닫기 + 6종
    await expect(dialog.getByRole('button', { name: /클래식/ })).toHaveAttribute('aria-pressed', 'true');
    await dialog.getByRole('button', { name: /사이드바/ }).click();
    await app.toast('사이드바 레이아웃으로 바꿨습니다.');
    await expect(page.locator('dialog.dym-templates[open]')).toHaveCount(0);
    await expect(app.paper.locator('body')).toHaveAttribute('data-template', 'sidebar');
    await expect(app.paper.locator('aside.side')).toBeVisible();

    // 레이아웃이 바뀌어도 문장 체크는 된다.
    await app.item('b-paynote-1').click();
    await expect(app.item('b-paynote-1')).toHaveClass(/dym-checked/);

    // 저장됐다: 다시 열어도, PDF용 데이터에도 남는다.
    await page.reload();
    await expect(app.paper.locator('body')).toHaveAttribute('data-template', 'sidebar');
    const [r] = await (await request.get('/api/resumes')).json();
    const full = await (await request.get(`/api/resumes/${r.id}`)).json();
    expect(full.data.template).toBe('sidebar');
  });

  test('이력서 목록에서 편집해 저장해도 레이아웃이 유지된다', async ({ app, page }) => {
    await app.open();
    await page.getByRole('button', { name: '레이아웃' }).click();
    await page.locator('dialog.dym-templates[open]').getByRole('button', { name: /모던/ }).click();
    await app.toast('모던 레이아웃으로 바꿨습니다.');
    await app.nav('이력서');
    await page.getByRole('link', { name: /^예시 이력서.*고친 시각/ }).click();
    await page.getByLabel('이력서 이름').fill('예시 이력서 (고침)');
    await page.getByRole('button', { name: '변경 사항 저장' }).click();
    await app.toast('변경 사항을 저장했습니다.');
    await page.getByRole('link', { name: '다듬기', exact: true }).click();
    await expect(app.paper.locator('body')).toHaveAttribute('data-template', 'modern');
  });

  test('긴 링크도 인쇄 영역 안에서 줄바꿈한다', async ({ app, page }) => {
    const link = `https://example.test/${'qw'.repeat(75)}`;
    const created = await page.request.post('/api/editor/resumes', {
      data: {
        title: '긴 링크 검증',
        data: {
          version: 1,
          basics: { name: '긴 링크 검증', links: [link] },
          sections: [
            {
              id: 'projects',
              kind: 'projects',
              title: '프로젝트',
              entries: [{ id: 'entry', title: '프로젝트 링크', bullets: [{ id: 'bullet', text: link }] }],
            },
          ],
        },
      },
    });
    await expect(created).toBeOK();
    const { id } = await created.json();
    await app.open(`#/resume/${id}`);
    await expect(app.item('bullet')).toHaveText(link);
    const overflow = await app.paper.locator('.page').evaluate(async (paper) => {
      await paper.ownerDocument.fonts.ready;
      return paper.scrollWidth - paper.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('리포트에서 짧은 자격 목록이 다음 쪽으로 밀리지 않고 항목과 날짜가 모두 인쇄된다', async ({ app, page }) => {
    const entries = Array.from({ length: 20 }, (_, index) => ({
      id: `cert-${index}`,
      title: `예시 자격 ${index + 1}호`,
      period: `${2000 + index}.05`,
      bullets: [],
    }));
    const created = await page.request.post('/api/editor/resumes', {
      data: {
        title: '자격 목록 인쇄',
        data: {
          version: 1,
          template: 'report',
          basics: { name: '예시 지원자', links: [] },
          sections: [
            {
              id: 'work',
              kind: 'experience',
              title: '경력',
              entries: [{ id: 'role', title: '예시 회사', bullets: [{ id: 'task', text: '제품을 설계했습니다.' }] }],
            },
            { id: 'certs', kind: 'certifications', title: '자격증', entries },
          ],
        },
      },
    });
    await expect(created).toBeOK();
    const { id } = await created.json();
    await app.open(`#/resume/${id}`);
    await expect(app.item('task')).toHaveCSS('word-break', 'keep-all');
    const pdf = await page.request.get(`/api/resumes/${id}/pdf`);
    await expect(pdf).toBeOK();
    const { text } = await extractText(new Uint8Array(await pdf.body()));
    expect(text).toHaveLength(1);
    const pageText = text[0]!.replace(/\s/g, '');
    for (const { title, period } of entries) expect(pageText).toContain(title.replace(/\s/g, '') + period);
  });

  test('접근성', async ({ app, page }) => {
    await app.open();
    await page.getByRole('button', { name: '레이아웃' }).click();
    await expect(page.locator('dialog.dym-templates[open]')).toBeVisible();
    await app.expectAccessible();
  });
});
