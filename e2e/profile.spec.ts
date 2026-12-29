import { readFileSync } from 'node:fs';
import { expect, test } from './fixtures';

test.describe('이력서 목록 및 편집', () => {
  test('새 이력서를 만들고 고쳐서 Ctrl+S로 저장한다', async ({ app, page }) => {
    await app.open('#/resume/list');
    await page.getByRole('button', { name: '새 이력서' }).click();
    await app.toast('새 이력서를 만들었습니다.');
    await expect(page).toHaveURL(/#\/resume\/edit\/[\w-]+$/);

    await page.getByLabel('이력서 이름').fill('백엔드 지원용');
    await page.getByLabel('이름', { exact: true }).fill('홍길동');
    await expect(page.locator('.hk-page-header')).toContainText('저장하지 않은 변경 있음');
    await page.keyboard.press('Control+s');
    await app.toast('변경 사항을 저장했습니다.');
    await expect(page.locator('.hk-page-header')).toContainText('저장됨');

    await page.reload();
    await expect(page.locator('h1')).toHaveText('백엔드 지원용');
    await expect(page.getByLabel('이름', { exact: true })).toHaveValue('홍길동');
  });

  test('섹션·항목·문장을 추가하고 순서를 바꾼다', async ({ app, page }) => {
    await app.open('#/resume/list');
    await page.getByRole('link', { name: /^예시 이력서.*고친 시각/ }).click();
    await page.getByRole('button', { name: '섹션 추가' }).click();
    const section = page.locator('section.hk-panel').filter({ has: page.getByRole('heading', { name: '새 섹션' }) });
    await section.getByRole('button', { name: '항목 추가' }).click();
    await section.getByLabel('제목', { exact: true }).fill('오픈소스 기여');
    await section.getByLabel('문장 1', { exact: true }).fill('라이브러리 버그 수정 PR 3건 병합');
    await section.getByRole('button', { name: '문장 추가' }).click();
    await section.getByLabel('문장 2', { exact: true }).fill('문서 번역');
    await section.getByRole('button', { name: '문장 2 위로 옮기기' }).click();
    await expect(section.getByLabel('문장 1', { exact: true })).toHaveValue('문서 번역');
    await page.getByRole('button', { name: '변경 사항 저장' }).click();
    await app.toast('변경 사항을 저장했습니다.');

    await page.getByRole('link', { name: '다듬기', exact: true }).click();
    await expect(app.paper.getByText('라이브러리 버그 수정 PR 3건 병합')).toBeVisible();
  });

  test('내용이 있는 섹션을 지울 때 확인을 받는다', async ({ app, page }) => {
    await app.open('#/resume/list');
    await page.getByRole('link', { name: /^예시 이력서.*고친 시각/ }).click();
    await page.getByRole('button', { name: '「프로젝트」 섹션 삭제' }).click();
    await expect(app.dialog.getByRole('heading', { name: /「프로젝트」 섹션을\(를\) 삭제할까요/ })).toBeVisible();
    await app.dialog.getByRole('button', { name: '취소' }).click();
    await expect(page.getByRole('heading', { name: '프로젝트', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '「프로젝트」 섹션 삭제' }).click();
    await app.dialog.getByRole('button', { name: '삭제' }).click();
    await expect(page.getByRole('heading', { name: '프로젝트', exact: true })).toHaveCount(0);
  });

  test('저장하지 않은 변경은 다른 화면에 다녀와도 남고, 다른 이력서를 열 때 묻는다', async ({ app, page, request }) => {
    await request.post('/api/editor/resumes', { data: { title: '두 번째' } });
    await app.open('#/resume/list');
    await page.getByRole('link', { name: /^예시 이력서.*고친 시각/ }).click();
    await page.getByLabel('이력서 이름').fill('고치는 중');

    await app.nav('공고');
    await app.nav('이력서');
    await expect(page.locator('.hk-banner--warning')).toContainText('「고치는 중」에 저장하지 않은 변경이 있습니다');
    await expect(page.locator('.hk-list__item').filter({ hasText: '예시 이력서' })).toContainText('저장 안 됨');

    await page.getByRole('link', { name: /^두 번째 고친 시각/ }).click();
    await expect(app.dialog.getByRole('heading', { name: '저장하지 않은 변경을 버릴까요?' })).toBeVisible();
    await app.dialog.getByRole('button', { name: '취소' }).click();
    await expect(page.locator('h1')).toHaveText('이력서 목록');

    await page.getByRole('link', { name: /^두 번째 고친 시각/ }).click();
    await app.dialog.getByRole('button', { name: '변경 버리기' }).click();
    await expect(page.locator('h1')).toHaveText('두 번째');
  });

  test('복제와 삭제', async ({ app, page }) => {
    await app.open('#/resume/list');
    await page.getByRole('button', { name: /예시 이력서.* 더 보기/ }).click();
    await page.getByRole('menuitem', { name: '복제' }).click();
    await app.toast('복제했습니다.');
    await app.nav('이력서');
    await expect(page.locator('.hk-list__item')).toHaveCount(2);

    await page
      .getByRole('button', { name: /더 보기/ })
      .first()
      .click();
    await page.locator('.hk-menu:popover-open').getByRole('menuitem', { name: '삭제' }).click();
    await expect(app.dialog.getByRole('heading', { name: '이력서를 삭제할까요?' })).toBeVisible();
    await app.dialog.getByRole('button', { name: '삭제' }).click();
    await app.toast('삭제했습니다.');
    await expect(page.locator('.hk-list__item')).toHaveCount(1);
  });

  test('이력서가 없으면 빈 화면에서 만들기를 안내한다', async ({ app, page, request }) => {
    const [r] = await (await request.get('/api/resumes')).json();
    await request.delete(`/api/editor/resumes/${r.id}`);
    await app.open('#/resume');
    await expect(page.getByRole('heading', { name: '아직 이력서가 없습니다' })).toBeVisible();
    await page.getByRole('link', { name: '포트폴리오에서 만들기' }).click();
    await expect(page.locator('h1')).toHaveText('포트폴리오');
  });
});

test.describe('가져오기', () => {
  test('붙여 넣은 글을 AI로 정리해 새 이력서로 저장한다', async ({ app, page }) => {
    await app.open('#/resume/import');
    await expect(page.getByRole('button', { name: 'AI로 정리하기' })).toBeDisabled();
    await page.getByLabel('이력서 내용').fill('이가상\n프론트엔드 개발자\n\n경력\n가상회사 2023.01 – 현재\n- React 관리자 화면 개발');
    await page.getByRole('button', { name: 'AI로 정리하기' }).click();
    await expect(page.getByLabel('이력서 이름')).toHaveValue('이가상 이력서');
    await expect(app.paper.getByText('React 관리자 화면 개발')).toBeVisible();
    await page.getByRole('button', { name: '새 이력서로 저장' }).click();
    await expect(page.locator('h1')).toHaveText('이가상 이력서');
    await app.toast('가져온 이력서를 저장했습니다.');
  });

  test('내보낸 JSON 파일을 다시 가져온다', async ({ app, page }) => {
    await app.open('#/resume/list');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: /예시 이력서.* 더 보기/ }).click();
    await page.getByRole('menuitem', { name: 'JSON 내보내기' }).click();
    const file = await (await download).path();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toBeTruthy();

    await page.getByRole('link', { name: '가져오기' }).click();
    await page.locator('#imp-file').setInputFiles(file);
    await expect(page.getByRole('heading', { name: '새 이력서로 저장' })).toBeVisible();
    await expect(app.paper.getByText('김예시')).toBeVisible();
  });

  test('JSON이 아닌 파일은 이유와 할 일을 알려 준다', async ({ app, page }) => {
    await app.open('#/resume/import');
    await page.locator('#imp-file').setInputFiles({ name: 'resume.json', mimeType: 'application/json', buffer: Buffer.from('not json') });
    await expect(page.locator('.hk-banner--danger')).toContainText('JSON 파일이 아닙니다');
  });
});

test('문서 탭에서 유형별로 만들고 기존 문서를 다른 탭에 옮긴다', async ({ app, page }) => {
  await app.open('#/resume/list');
  const filters = page.getByRole('group', { name: '문서 유형' });
  await expect(filters.getByRole('button', { name: '포트폴리오', exact: true })).toHaveCount(0);
  await expect(filters.getByRole('button', { name: '자기소개서', exact: true })).toHaveCount(0);
  await filters.getByRole('button', { name: '문서 탭 추가' }).click();
  const addType = page.getByRole('dialog', { name: '문서 탭 추가' });
  await addType.getByLabel('탭 이름').fill('자기소개서');
  await addType.getByRole('button', { name: '추가', exact: true }).click();
  await page.getByRole('button', { name: '새 자기소개서' }).click();
  await expect(page.getByRole('combobox', { name: '문서 유형', exact: true })).toHaveValue('자기소개서');
  await page.getByLabel('문서 이름').fill('지원 동기');
  await page.getByRole('button', { name: '변경 사항 저장' }).click();
  await app.toast('변경 사항을 저장했습니다.');
  await app.nav('이력서');
  await expect(page.getByRole('link', { name: /^지원 동기 고친 시각/ })).toBeVisible();

  await filters.getByRole('button', { name: '문서 탭 추가' }).click();
  const dialog = page.getByRole('dialog', { name: '문서 탭 추가' });
  await dialog.getByLabel('탭 이름').fill('프로젝트 제안서');
  await dialog.getByRole('button', { name: '추가', exact: true }).click();
  await expect(filters.getByRole('button', { name: '프로젝트 제안서' })).toHaveAttribute('aria-pressed', 'true');
  await filters.getByRole('button', { name: '자기소개서', exact: true }).click();
  await page.getByRole('link', { name: /^지원 동기 고친 시각/ }).click();
  await page.getByRole('combobox', { name: '문서 유형', exact: true }).selectOption('프로젝트 제안서');
  await page.getByRole('button', { name: '변경 사항 저장' }).click();
  await app.toast('변경 사항을 저장했습니다.');
  await page.goto('/#/resume/list');
  await filters.getByRole('button', { name: '프로젝트 제안서' }).click();
  await expect(page.getByRole('link', { name: /^지원 동기 고친 시각/ })).toBeVisible();
  await filters.getByRole('button', { name: '탭 이름 변경' }).click();
  const rename = page.getByRole('dialog', { name: '탭 이름 변경' });
  await rename.getByLabel('탭 이름').fill('프로젝트 소개서');
  await rename.getByRole('button', { name: '저장', exact: true }).click();
  await page.reload();
  await expect(filters.getByRole('button', { name: '프로젝트 제안서', exact: true })).toHaveCount(0);
  await filters.getByRole('button', { name: '프로젝트 소개서', exact: true }).click();
  await expect(page.getByRole('link', { name: /^지원 동기 고친 시각/ })).toBeVisible();
  await filters.getByRole('button', { name: '이력서', exact: true }).click();
  await expect(page.getByRole('link', { name: /^지원 동기 고친 시각/ })).toHaveCount(0);
});
