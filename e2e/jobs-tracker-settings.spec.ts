import type { Page } from '@playwright/test';
import { type App, expect, test } from './fixtures';

const jobLinks = (page: Page) => page.getByRole('list', { name: '공고 목록' }).getByRole('link');

async function addJob(app: App, company = '예시페이', title = '백엔드 개발자') {
  await app.page.getByRole('button', { name: '공고 추가', exact: true }).click();
  await app.dialog.getByRole('button', { name: '직접 입력' }).click();
  await app.dialog.getByLabel('회사명').fill(company);
  await app.dialog.getByLabel('공고명').fill(title);
  await app.dialog.getByLabel('본문').fill('자격 요건: Kotlin, Spring Boot, MySQL, Kafka 3년 이상');
  await app.dialog.getByRole('button', { name: '공고 저장' }).click();
  // 같은 문구의 이전 토스트가 남아 있을 수 있으니 대화상자가 닫히고 목록에 들어온 것까지 확인한다.
  // 만들면 그 공고의 상세 모달이 열린다.
  await expect(app.page.locator('dialog.dym-modal[open]').getByRole('heading', { name: company, level: 2 })).toBeVisible();
}

async function closeModal(app: App) {
  await app.page.getByRole('button', { name: '공고 닫기' }).click();
  await expect(app.page.locator('dialog.dym-modal[open]')).toHaveCount(0);
}

test.describe('공고', () => {
  test('빈 목록은 할 일을 안내한다', async ({ app, page }) => {
    await app.open('#/jobs');
    await expect(page.getByRole('heading', { name: '아직 공고가 없습니다' })).toBeVisible();
  });

  test('텍스트로 만든 공고 초안은 확인하고 저장할 수 있다', async ({ app, page }) => {
    await app.open('#/jobs');
    await page.getByRole('button', { name: '공고 추가', exact: true }).click();
    await app.dialog.getByLabel('공고 링크 또는 본문').fill('테스트 회사에서 Kotlin 백엔드 개발자를 채용합니다.');
    await app.dialog.getByRole('button', { name: 'Kiro로 정리' }).click();
    await expect(app.dialog.getByLabel('회사명')).toHaveValue('테스트 회사');
    await app.dialog.getByLabel('공고명').fill('백엔드 플랫폼 개발자');
    await app.dialog.getByRole('button', { name: '공고 저장' }).click();
    await expect(page.getByRole('heading', { name: '테스트 회사' })).toBeVisible();
    await expect(page.getByText('백엔드 플랫폼 개발자', { exact: true }).last()).toBeVisible();
  });

  test('붙여 넣은 캡처가 Kiro 초안 요청에 들어간다', async ({ app, page }) => {
    await app.open('#/jobs');
    await page.getByRole('button', { name: '공고 추가', exact: true }).click();
    await app.dialog.getByLabel('공고 링크 또는 본문').evaluate(async (field) => {
      const canvas = document.createElement('canvas');
      const drawing = canvas.getContext('2d')!;
      drawing.fillText('Kotlin backend role', 10, 30);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('테스트 캡처를 만들 수 없습니다.'))), 'image/png');
      });
      const data = new DataTransfer();
      data.items.add(new File([blob], '공고.png', { type: 'image/png' }));
      field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect(app.dialog.getByText('공고.png', { exact: true })).toBeVisible();
    const sent = page.waitForRequest((req) => req.url().endsWith('/api/jobs/import') && req.method() === 'POST');
    await app.dialog.getByRole('button', { name: 'Kiro로 정리' }).click();
    expect((await sent).postDataJSON().image.mimeType).toBe('image/jpeg');
    await expect(app.dialog.getByLabel('회사명')).toHaveValue('테스트 회사');
  });

  test('예시 이력서만 있으면 공고 일치율을 표시하지 않는다', async ({ app, page }) => {
    await app.open('#/jobs');
    await addJob(app);
    await expect(app.dialog.getByText('비교 자료 부족')).toBeVisible();
    await closeModal(app);
    await expect(jobLinks(page)).toContainText('예시페이');
    await expect(jobLinks(page)).not.toContainText(/비교 자료 부족|\d+% 일치/);
    await expect(page.getByRole('region', { name: '추천 공고' }).getByRole('button', { name: /% 일치/ })).toHaveCount(0);
    await expect(page.getByRole('list', { name: '공고 목록' }).getByRole('button', { name: /분석/ })).toHaveCount(0);
  });

  test('기본 이력서가 있으면 공고를 직접 추가한 뒤 적합도와 키워드가 나온다', async ({ app, page }) => {
    await app.addGeneralResume();
    await app.open('#/jobs');
    await addJob(app);
    await expect(page).toHaveURL(/#\/jobs\/[\w-]+$/);
    const modal = page.locator('dialog.dym-modal[open]');
    const fit = modal.locator('.dym-fit .dym-match');
    await expect(fit).toContainText(/\d+% 일치/);
    const score = (await fit.textContent()) ?? '';
    const keywords = modal.getByRole('region', { name: '이력서 키워드 비교' });
    await expect(keywords.getByRole('heading', { name: '맞는 키워드' })).toBeVisible();
    await expect(keywords.locator('.hk-badge--success').filter({ hasText: 'Kotlin' })).toBeVisible();
    await closeModal(app);
    await expect(page).toHaveURL(/#\/jobs$/);
    const row = jobLinks(page).filter({ hasText: '예시페이' });
    await expect(row.locator('.dym-match')).toHaveText(score);
    await expect(row).not.toContainText(/Kotlin|Kafka/);
    const feature = page.getByRole('region', { name: '추천 공고' });
    await feature.getByRole('button', { name: /% 일치/ }).click();
    const facts = feature.locator('#job-comparison-info');
    await expect(facts).toBeVisible();
    await expect(facts).toContainText('Kotlin');
    await expect(facts).toContainText('Kafka');
    await page.keyboard.press('Escape');
    await expect(facts).toBeHidden();
  });

  test('필수 칸이 비면 대화상자 안에서 알려 준다', async ({ app, page }) => {
    await app.open('#/jobs');
    await page.getByRole('button', { name: '공고 추가', exact: true }).click();
    await app.dialog.getByRole('button', { name: '직접 입력' }).click();
    await app.dialog.getByLabel('회사명').fill('예시페이');
    await app.dialog.getByLabel('공고명').fill('개발자');
    await app.dialog.getByLabel('본문').fill('   ');
    await app.dialog.getByRole('button', { name: '공고 저장' }).click();
    await expect(app.dialog.locator('.hk-banner--danger')).toContainText('본문을 입력해 주세요');
    await app.dialog.getByRole('button', { name: '취소' }).click();
    await expect(app.dialog).toHaveCount(0);
  });

  test('저장, 숨기기, 필터', async ({ app, page }) => {
    await app.open('#/jobs');
    await addJob(app, '가나다', '서버 개발자');
    await page.locator('dialog.dym-modal[open]').getByRole('button', { name: '저장', exact: true }).click();
    await expect(page.getByRole('button', { name: '저장 해제' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '가나다 공고 더 보기' }).click();
    await page.getByRole('menuitem', { name: '목록에서 숨기기' }).click();
    await expect(page.locator('dialog.dym-modal[open]')).toContainText('숨김');
    await closeModal(app);

    // 숨긴 공고는 기본 목록과 「저장」에서 빠지고 「숨김」에만 보인다.
    const filters = page.getByRole('group', { name: '상태로 거르기' });
    await expect(page.getByRole('heading', { name: '아직 공고가 없습니다' })).toBeVisible();
    await page.getByRole('button', { name: '필터', exact: true }).click();
    await filters.getByRole('button', { name: '저장' }).click();
    await expect(page.getByRole('heading', { name: '조건에 맞는 공고가 없습니다' })).toBeVisible();
    await filters.getByRole('button', { name: '숨김' }).click();
    await expect(jobLinks(page)).toHaveCount(1);
    await expect(jobLinks(page)).toContainText('가나다');
    await page
      .getByRole('button', { name: '필터 해제' })
      .or(filters.getByRole('button', { name: '전체' }))
      .first()
      .click();
    await expect(jobLinks(page)).toHaveCount(0);
  });

  test('검색어로 거른다', async ({ app, page }) => {
    await app.open('#/jobs');
    await addJob(app, '가나다', '서버 개발자');
    await closeModal(app);
    await addJob(app, '라마바', '프론트엔드 개발자');
    await closeModal(app);
    await page.getByRole('searchbox', { name: '검색' }).fill('라마');
    await expect(jobLinks(page)).toHaveCount(1);
    await expect(jobLinks(page)).toContainText('라마바');
  });

  test('공고 내용을 안전하게 수정하고 다시 채점한다', async ({ app, page }) => {
    await app.open('#/jobs');
    await addJob(app);
    const body = page.getByRole('textbox', { name: '공고 본문' });
    await expect(body).toHaveCount(0);
    await page.getByRole('button', { name: '공고 내용 수정' }).click();
    const save = page.getByRole('button', { name: '변경 사항 저장' });
    await expect(save).toBeDisabled();
    await page.getByLabel('공고명').fill('플랫폼 엔지니어');
    await body.fill('Go, Rust, Kubernetes');
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: '수정한 공고 내용을 버릴까요?' }).getByRole('button', { name: '취소' }).click();
    await expect(body).toHaveValue('Go, Rust, Kubernetes');
    await save.click();
    await app.toast('공고 내용을 저장했습니다.');
    await expect(page.getByRole('region', { name: '공고 본문' })).toContainText('Go, Rust, Kubernetes');
    await closeModal(app);
    await expect(jobLinks(page)).toContainText('플랫폼 엔지니어');
  });

  test('링크와 본문을 함께 등록한 뒤 새 입력을 계속하고 중복 공고를 연다', async ({ app, page }) => {
    const url = 'https://example.org/careers/platform-001';
    await app.open('#/jobs');
    await page.getByRole('button', { name: '공고 추가', exact: true }).click();
    const source = app.dialog.getByLabel('공고 링크 또는 본문');
    await source.fill(`${url}\n\nKubernetes 인프라 운영`);
    await app.dialog.getByRole('button', { name: '직접 입력' }).click();
    await expect(app.dialog.getByLabel('공고 본문')).toHaveValue('Kubernetes 인프라 운영');
    await expect(app.dialog.getByLabel(/원문 주소/)).toHaveValue(url);
    await app.dialog.getByLabel('회사명').fill('예시플랫폼');
    await app.dialog.getByLabel('공고명').fill('플랫폼 엔지니어');
    await app.dialog.getByRole('button', { name: '저장하고 계속 추가' }).click();
    await expect(source).toBeFocused();
    await expect(source).toHaveValue('');
    await source.fill(`${url}\n공고 본문을 다시 등록합니다.`);
    await app.dialog.getByRole('button', { name: '직접 입력' }).click();
    await app.dialog.getByLabel('회사명').fill('예시플랫폼');
    await app.dialog.getByLabel('공고명').fill('플랫폼 엔지니어');
    await app.dialog.getByRole('button', { name: '공고 저장' }).click();
    await app.dialog.getByRole('link', { name: '등록된 공고 열기' }).click();
    await expect(page.getByRole('dialog', { name: '예시플랫폼' }).getByRole('link', { name: '공고 원문 보기' })).toHaveAttribute('href', url);
    await closeModal(app);
    await expect(jobLinks(page)).toHaveCount(1);
  });

  test('공고에 기존 이력서를 연결하고 편집한 뒤 연결을 해제할 수 있다', async ({ app, page }) => {
    const [resume] = await (await page.request.get('/api/resumes')).json();
    await app.open('#/jobs');
    await addJob(app);
    const jobUrl = page.url();
    const documents = page.getByRole('region', { name: '지원 서류' });
    const link = documents.getByRole('link', { name: resume.title, exact: true });
    await documents.getByRole('button', { name: '문서 연결', exact: true }).click();
    await documents.getByLabel('연결할 문서').selectOption(resume.id);
    await documents.getByRole('checkbox', { name: '이 공고의 대표 이력서로 사용' }).check();
    await documents.getByRole('button', { name: '문서 연결', exact: true }).click();
    await expect(documents.getByText('대표 이력서', { exact: true })).toBeVisible();
    await expect(documents.getByRole('link', { name: `${resume.title} 편집본 PDF` })).toHaveAttribute('href', `/api/resumes/${resume.id}/pdf`);
    await closeModal(app);
    await jobLinks(page).hover();
    await expect(jobLinks(page).getByText('서류 1개')).toBeVisible();
    await jobLinks(page).click();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`#/resume/${resume.id}\\?job=`));
    await expect(page.getByRole('button', { name: '공고 선택 해제' })).toBeVisible();

    await page.goto(jobUrl);
    await documents.getByRole('button', { name: `${resume.title} 연결 해제` }).click();
    await app.dialog.getByRole('button', { name: '연결 해제', exact: true }).click();
    await expect(documents.getByText('아직 연결된 지원 서류가 없습니다.')).toBeVisible();
    expect((await page.request.get(`/api/resumes/${resume.id}`)).status()).toBe(200);
    await closeModal(app);
    await jobLinks(page).hover();
    await expect(jobLinks(page).locator('.dym-job-doc-state')).toHaveCount(0);
    await expect(jobLinks(page)).not.toContainText(/서류 없음|이력서 보기|서류 1개/);
  });

  test('공유 문서를 열 때 누른 공고를 편집 화면과 새로고침 후에도 유지한다', async ({ app, page }) => {
    const [resume] = await (await page.request.get('/api/resumes')).json();
    const jobs = [];
    for (const company of ['첫 회사', '둘째 회사']) {
      const job = await page.request.post('/api/jobs', { data: { company, title: '플랫폼 엔지니어', description: 'Kubernetes' } });
      await expect(job).toBeOK();
      const { id } = await job.json();
      await expect(await page.request.put(`/api/jobs/${id}/documents/${resume.id}`, { data: {} })).toBeOK();
      jobs.push({ id, company });
    }
    for (const { id, company } of jobs) {
      await app.open(`#/jobs/${id}`);
      const section = page.getByRole('region', { name: '지원 서류' });
      await section.getByRole('link', { name: resume.title, exact: true }).click();
      const target = page.getByRole('link', { name: `${company} 플랫폼 엔지니어 공고`, exact: true });
      await expect(target).toHaveAttribute('href', `#/jobs/${id}`);
      await page.reload();
      await expect(target).toBeVisible();
      await page.getByRole('link', { name: '내용 편집', exact: true }).click();
      await page.getByRole('link', { name: '다듬기', exact: true }).click();
      await expect(target).toBeVisible();
    }
  });

  test('삭제는 확인을 받는다', async ({ app, page }) => {
    await app.open('#/jobs');
    await addJob(app);
    await page.getByRole('button', { name: '예시페이 공고 더 보기' }).click();
    await page.getByRole('menuitem', { name: '공고 삭제' }).click();
    await expect(app.dialog.getByRole('heading', { name: '공고를 삭제할까요?' })).toBeVisible();
    await app.dialog.getByRole('button', { name: '삭제' }).click();
    await app.toast('공고를 삭제했습니다.');
    await expect(page).toHaveURL(/#\/jobs$/);
    await expect(page.locator('dialog.dym-modal[open]')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '아직 공고가 없습니다' })).toBeVisible();
  });

  test('원티드 가져오기 대화상자는 검색어를 요구한다', async ({ app, page }) => {
    await app.open('#/jobs');
    await page.getByRole('button', { name: '공고 관리' }).click();
    await page.getByRole('menuitem', { name: '원티드에서 가져오기' }).click();
    await app.dialog.getByRole('button', { name: '공고 가져오기' }).click();
    await expect(app.dialog.locator('.hk-banner--danger')).toContainText('검색어를 입력해 주세요');
  });
});

test.describe('지원 공고', () => {
  test('공고에서 추가하고 단계를 바꾼다', async ({ app, page }) => {
    await app.open('#/jobs');
    await addJob(app);
    await app.dialog.getByRole('button', { name: '지원', exact: true }).click();
    await app.toast('지원 공고에 추가했습니다.');
    await expect(app.dialog.getByRole('link', { name: '지원 공고 보기' })).toHaveAttribute('href', /^#\/tracker\/[\w-]+$/);
    await expect(app.dialog.getByRole('button', { name: '지원', exact: true })).toHaveCount(0);

    await closeModal(app);
    await app.nav('지원 공고');
    const row = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: /예시페이.*백엔드 개발자/ }) });
    await expect(row.getByText('지원 예정', { exact: true })).toBeVisible();
    await expect(page.locator('.dym-stats div').filter({ hasText: '진행 중' }).locator('dd')).toHaveText('1');

    await page.getByRole('button', { name: '예시페이 지원 기록 편집' }).click();
    await app.dialog.getByLabel('단계').selectOption('1차 면접');
    await app.dialog.getByLabel(/다음 할 일/).fill('12/3 1차 면접');
    await app.dialog.getByRole('button', { name: '변경 사항 저장' }).click();
    await app.toast('지원 기록을 저장했습니다.');
    await expect(row.getByText('1차 면접', { exact: true })).toBeVisible();
    await expect(row).toContainText('12/3 1차 면접');
    await expect(page.locator('.dym-stats div').filter({ hasText: '면접 단계' }).locator('dd')).toHaveText('1');

    await page.reload();
    await expect(row.getByText('1차 면접', { exact: true })).toBeVisible();
    const filter = page.getByRole('combobox', { name: '지원 단계' });
    await filter.selectOption('지원 예정');
    await expect(row).toHaveCount(0);
    await filter.selectOption('1차 면접');
    await expect(row).toHaveCount(1);
    const search = page.getByRole('searchbox', { name: '지원 공고 검색' });
    await search.fill('해당 없음');
    await expect(row).toHaveCount(0);
    await page.getByRole('button', { name: '필터 해제' }).click();
    await expect(search).toHaveValue('');
    await expect(filter).toHaveValue('');
    await expect(row).toHaveCount(1);
  });

  test('지원 기록 삭제는 확인을 받는다', async ({ app, page }) => {
    await app.open('#/jobs');
    await addJob(app);
    await app.dialog.getByRole('button', { name: '지원', exact: true }).click();
    await app.toast('지원 공고에 추가했습니다.');
    await closeModal(app);
    await app.nav('지원 공고');
    await page.getByRole('button', { name: '예시페이 지원 기록 편집' }).click();
    await app.dialog.getByRole('button', { name: '지원 기록 삭제' }).click();
    await expect(page.locator('dialog[open]').last().getByRole('heading', { name: '지원 기록을 삭제할까요?' })).toBeVisible();
    await page.locator('dialog[open]').last().getByRole('button', { name: '삭제', exact: true }).click();
    await app.toast('지원 기록을 삭제했습니다.');
    await expect(page.getByRole('heading', { name: '아직 지원 기록이 없습니다' })).toBeVisible();
  });
});

test.describe('설정', () => {
  test('설치된 CLI와 켜짐 상태를 보여 주고 끄고 켤 수 있다', async ({ app, page }) => {
    await app.open('#/settings');
    const sw = page.getByRole('switch', { name: /Claude Code/ });
    await expect(sw).toBeChecked();
    const row = page.locator('.dym-provider').filter({ hasText: 'Claude Code' });
    await expect(row).toContainText('설치됨');
    const details = row.getByRole('button', { name: 'Claude Code 연결 설정' });
    await expect(details).toHaveAttribute('aria-expanded', 'false');
    await details.click();
    await expect(row.getByRole('button', { name: '연결 테스트' })).toBeVisible();
    await details.click();
    await expect(row.getByRole('button', { name: '연결 테스트' })).toHaveCount(0);
    await row.locator('label.hk-switch').click();
    await app.toast(/껐습니다/);
    await expect(sw).not.toBeChecked();
    await app.nav('이력서');
    await page.getByRole('link', { name: /예시 이력서.* 다듬기/ }).click();
    await expect(page.locator('#chat-log')).toContainText('아직 AI가 연결되지 않았습니다');
    await expect(app.chatInput).toBeDisabled();
  });

  test('API 키가 필요한 제공자는 키 입력을 먼저 연다', async ({ app, page }) => {
    await app.open('#/settings');
    const row = page.locator('.dym-provider').filter({ hasText: 'OpenAI' }).first();
    await row.locator('label.hk-switch').click();
    await expect(row.getByRole('switch')).not.toBeChecked();
    await expect(row.locator('input[type="password"]')).toBeFocused();
    await expect(row).toContainText('API 키를 입력하고');
  });

  test('이 컴퓨터 정보를 보여 준다', async ({ app, page }) => {
    await app.open('#/settings');
    await expect(page.getByRole('heading', { name: '이 컴퓨터' })).toBeVisible();
    await expect(page.locator('.dym-code')).toContainText('dym-e2e-');
  });
});
