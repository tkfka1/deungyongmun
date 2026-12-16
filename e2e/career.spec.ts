import { expect, test } from './fixtures';

test('경력 메모가 프로필별 그래프에 저장되고 이력서로 이어진다', async ({ app, page }) => {
  await app.open('#/profile');
  await expect(page.getByRole('heading', { name: '내 경력', exact: true })).toBeVisible();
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
  await expect(saved.getByRole('button', { name: '정산 배치' })).toBeVisible();
  await expect(saved.getByRole('button', { name: 'Kotlin' })).toHaveCount(0);
  await saved.getByLabel('분류').selectOption('skills');
  await expect(saved.getByText('검색 조건에 맞는 기록이 없습니다.')).toBeVisible();
  await saved.getByLabel('기록 검색').clear();
  await expect(saved.getByRole('button', { name: 'Kotlin' })).toBeVisible();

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
  await page.getByRole('button', { name: '이 공고용 이력서 만들기' }).click();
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
