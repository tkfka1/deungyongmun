import { expect, test } from './fixtures';

test('경력 메모가 프로필별 그래프에 저장되고 이력서로 이어진다', async ({ app, page }) => {
  await app.open('#/profile');
  await expect(page.getByRole('heading', { name: '포트폴리오', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /예시 이력서/ })).toHaveCount(0);
  await page.getByLabel('경력 메모').fill('정산 배치, Kotlin, 장애 대응');
  await page.getByRole('button', { name: 'AI로 정리' }).click();
  await expect(page.getByText('정산 배치 → 사용 기술 → Kotlin')).toBeVisible();
  await page.getByRole('button', { name: '경력 기록에 저장' }).click();
  await expect(page.getByRole('status')).toContainText('저장했습니다');
  await page.reload();
  await expect(page.getByText('사용 기술 · Kotlin')).toBeVisible();
  const graph = await (await page.request.get('/api/career')).json();
  expect(graph.items).toHaveLength(2);
  expect(graph.links).toHaveLength(1);
  const saved = page.getByRole('region', { name: '저장한 기록' });
  await saved.getByLabel('기록 검색').fill('장애');
  await expect(saved.getByRole('button', { name: '정산 배치', exact: true })).toBeVisible();
  await expect(saved.getByRole('button', { name: 'Kotlin', exact: true })).toHaveCount(0);
  await saved.getByRole('button', { name: /^기술 1\s*건$/ }).click();
  await expect(saved.getByText('검색 조건에 맞는 기록이 없습니다.')).toBeVisible();
  await saved.getByLabel('기록 검색').clear();
  await expect(saved.getByRole('button', { name: 'Kotlin', exact: true })).toBeVisible();

  await page.getByRole('button', { name: '기본 정보 편집' }).click();
  const basics = page.getByRole('dialog', { name: '기본 정보 편집' });
  await basics.getByLabel('이름', { exact: true }).fill('테스트 이름');
  await basics.getByRole('button', { name: '저장', exact: true }).click();
  await expect(basics).toBeHidden();

  await page.getByRole('button', { name: '이력서 초안 만들기' }).click();
  await expect(page.getByRole('heading', { name: '경력 기록으로 만든 이력서' })).toBeVisible();
  const id = new URL(page.url()).hash.split('/').at(-1);
  const resume = await (await page.request.get(`/api/resumes/${id}`)).json();
  expect(resume.data.basics.name).toBe('테스트 이름');
  expect(JSON.stringify(resume.data.sections)).toContain('Kotlin');
  expect(resume.data.sections.find((section: { kind: string }) => section.kind === 'projects').entries[0].bullets[0].text).toBe('장애 대응');

  const another = await page.request.post('/api/profiles', { data: { name: '다른 프로필' } });
  expect(another.status()).toBe(201);
  expect(await (await page.request.get('/api/career')).json()).toMatchObject({ items: [], links: [] });
});

test('공고 키워드와 연결된 경력을 추천하고 같은 작업본에 한 번만 추가한다', async ({ app, page }) => {
  const saved = await page.request.post('/api/career/memos', {
    data: {
      text: 'Kotlin을 쓴 정산 배치에서 새벽 장애 대응, 별개로 운전면허 보유',
      draft: {
        items: [
          { kind: 'projects', name: '정산 배치', detail: '새벽 장애 대응' },
          { kind: 'skills', name: 'Kotlin', detail: '' },
          { kind: 'certifications', name: '운전면허', detail: '' },
        ],
        links: [{ from: 0, to: 1, label: '사용 기술' }],
      },
    },
  });
  expect(saved.status()).toBe(201);
  const graph = await saved.json();
  const project = graph.items.find((item: { name: string }) => item.name === '정산 배치');
  const jobResponse = await page.request.post('/api/jobs', { data: { company: '예시 기업', title: '서버 개발자', description: 'Kotlin 개발 경험' } });
  const job = await jobResponse.json();
  await app.open(`#/jobs/${job.id}`);
  await expect(page.getByText('공고 키워드 · Kotlin')).toBeVisible();
  await expect(page.getByText('Kotlin과 연결됨 · 사용 기술')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /운전면허/ })).toHaveCount(0);
  await page.getByRole('button', { name: '맞춤 이력서 만들기' }).click();
  await expect(page).toHaveURL(new RegExp(`#/resume/[^/?]+\\?job=${job.id}$`));
  const resumeId = new URL(page.url()).hash.split('?')[0]?.split('/').at(-1);
  const automatic = await (await page.request.get(`/api/resumes/${resumeId}`)).json();
  expect(JSON.stringify(automatic.data.sections)).toContain('새벽 장애 대응');
  expect(JSON.stringify(automatic.data.sections)).not.toContain('운전면허');

  await app.open(`#/jobs/${job.id}`);
  await page.getByRole('checkbox', { name: '정산 배치 · 프로젝트' }).check();
  await page.getByRole('button', { name: '이력서에 넣을 문장 검토' }).click();
  await expect(page.getByRole('textbox', { name: '정산 배치' })).toHaveValue('새벽 장애 대응');
  await page.getByRole('button', { name: '검토한 문장 반영' }).click();
  await expect(page).toHaveURL(new RegExp(`#/resume/${resumeId}\\?job=${job.id}$`));
  const same = await page.request.post(`/api/jobs/${job.id}/resume`, { data: { careerIds: [project.id] } });
  expect(await same.json()).toEqual({ resumeId });
  const resume = await (await page.request.get(`/api/resumes/${resumeId}`)).json();
  const projects = resume.data.sections.find((section: { kind: string }) => section.kind === 'projects');
  expect(projects.entries).toHaveLength(1);
  expect(projects.entries[0].bullets.map((bullet: { text: string }) => bullet.text)).toEqual(['새벽 장애 대응']);

  await page.request.post('/api/profiles', { data: { name: '다른 프로필' } });
  const otherJob = await (
    await page.request.post('/api/jobs', { data: { company: '예시 기업', title: '서버 개발자', description: 'Kotlin 개발 경험' } })
  ).json();
  expect(await (await page.request.get(`/api/jobs/${otherJob.id}/career-recommendations`)).json()).toEqual([]);
  expect((await page.request.post(`/api/jobs/${otherJob.id}/resume`, { data: { careerIds: [project.id] } })).status()).toBe(409);
});

test('분류를 만들고 이름을 바꾸며 기록마다 코멘트를 저장한다', async ({ app, page }) => {
  await page.request.post('/api/career/memos', {
    data: {
      text: '프로젝트에서 정산 장애 대응',
      draft: { items: [{ kind: 'projects', name: '정산 배치', detail: '장애 대응' }], links: [] },
    },
  });
  await app.open('#/profile/career');
  await page.getByRole('button', { name: '분류 관리' }).click();
  let dialog = page.getByRole('dialog', { name: '분류 관리' });
  await dialog.getByLabel('편집할 분류').selectOption('projects');
  await dialog.getByLabel('분류 이름').fill('프로젝트 경험');
  await dialog.getByRole('button', { name: '저장', exact: true }).click();
  const saved = page.getByRole('region', { name: '저장한 기록' }).getByRole('list');
  await expect(saved.getByText('프로젝트 경험', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: '분류 관리' }).click();
  dialog = page.getByRole('dialog', { name: '분류 관리' });
  await dialog.getByLabel('분류 이름').fill('운영 경험');
  await dialog.getByRole('button', { name: '저장', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: '정산 배치', exact: true }).click();
  dialog = page.getByRole('dialog', { name: '경력 기록 수정' });
  await dialog.getByLabel('분류', { exact: true }).selectOption({ label: '운영 경험' });
  await dialog.getByLabel('코멘트', { exact: true }).fill('장애 시간은 다시 확인');
  await dialog.getByRole('button', { name: '저장', exact: true }).click();
  await page.reload();
  const item = saved.getByText('운영 경험', { exact: true });
  await expect(item).toBeVisible();
  await expect(page.getByText('코멘트 · 장애 시간은 다시 확인')).toBeVisible();
  await page.getByRole('button', { name: '이력서 초안 만들기' }).click();
  await expect(page.getByRole('heading', { name: '경력 기록으로 만든 이력서' })).toBeVisible();
  const resumeId = new URL(page.url()).hash.split('/').at(-1);
  const resume = await (await page.request.get(`/api/resumes/${resumeId}`)).json();
  expect(resume.data.sections[0].title).toBe('운영 경험');
  expect(JSON.stringify(resume.data)).not.toContain('장애 시간은 다시 확인');
});

test('경력 합계, 연도별 기록, 양방향 관계 및 자격 갱신 확인', async ({ app, page }) => {
  const result = await page.request.post('/api/career/memos', {
    data: {
      text: '예시 경력 묶음',
      draft: {
        items: [
          { kind: 'experience', name: '첫 번째 회사', detail: '2019.11 ~ 2020.03 인턴' },
          { kind: 'experience', name: '두 번째 회사', detail: '2020.03 ~ 2020.12' },
          { kind: 'projects', name: '도서 검색', detail: '2020.04 ~ 2020.08 검색 개선' },
          { kind: 'skills', name: 'Kotlin', detail: '서버 개발' },
          { kind: 'certifications', name: '가상 자격', detail: '2020.03.21 취득. 만료일 2022.03.20.' },
          { kind: 'certifications', name: '별도 자격', detail: '2019.01 취득.' },
        ],
        links: [
          { from: 1, to: 2, label: '수행' },
          { from: 2, to: 3, label: '사용 기술' },
        ],
      },
    },
  });
  await expect(result).toBeOK();
  await app.open('#/profile');
  const region = page.getByRole('region', { name: '저장한 기록' });
  await expect(page.getByText('근무 기간 1년 2개월')).toBeVisible();
  await region.getByRole('button', { name: /^스펙 3\s*건$/ }).click();
  await expect(region.getByRole('listitem')).toHaveCount(3);
  await expect(region.getByRole('list').getByRole('heading', { level: 3 })).toHaveText(['기술', '자격증']);
  await region.getByRole('button', { name: /^자격증 2\s*건$/ }).click();
  await expect(region.getByRole('listitem')).toHaveCount(2);
  await region.getByRole('button', { name: '직접 추가' }).click();
  await expect(app.dialog.getByLabel('분류', { exact: true })).toHaveValue('certifications');
  await app.dialog.getByRole('button', { name: '취소', exact: true }).click();
  await region.getByRole('button', { name: '조건 지우기' }).click();
  await region.getByRole('button', { name: '타임라인' }).click();
  await expect(region.getByRole('heading', { level: 3 })).toHaveText(['2020년', '2019년', '날짜 미입력']);
  await expect(region.getByRole('listitem').first()).toContainText('도서 검색');
  await region.getByRole('button', { name: '두 번째 회사 연결 기록 1건' }).click();
  await expect(region.getByRole('listitem')).toHaveCount(1);
  await expect(region.getByText('두 번째 회사 → 수행 → 도서 검색')).toBeVisible();
  await region.getByRole('button', { name: '도서 검색 연결 기록 2건' }).click();
  await expect(region.getByRole('listitem')).toHaveCount(2);
  await expect(region.getByText('도서 검색 → 사용 기술 → Kotlin')).toBeVisible();
  await region.getByRole('button', { name: '이전', exact: true }).click();
  await expect(region.getByText('두 번째 회사에 연결된 기록')).toBeVisible();
  await region.getByRole('button', { name: '전체 보기' }).click();
  await region.getByRole('button', { name: '갱신 확인 1건' }).click();
  await expect(region.getByRole('listitem')).toHaveCount(1);
  await expect(region.getByText('만료일 경과')).toBeVisible();
  await expect(region.getByText('가상 자격')).toBeVisible();
  await region.getByRole('button', { name: '조건 지우기' }).click();
  await expect(region.getByRole('listitem')).toHaveCount(6);
  await app.expectAccessible();
});
