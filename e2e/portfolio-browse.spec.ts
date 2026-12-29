import type { APIRequestContext } from '@playwright/test';
import type { CareerDraft, CareerGraph } from '../src/shared/career.js';
import { expect, test } from './fixtures';

const lastProject = '정산 도구 32';
const lastSkill = 'DataInfrastructure'.repeat(5);
const evidence = '대금 지급 시 중복 요청을 차단했습니다.';

async function seedPortfolio(request: APIRequestContext) {
  const created = await request.post('/api/career/categories', { data: { name: '발표' } });
  await expect(created).toBeOK();
  const { categories }: CareerGraph = await created.json();
  const talks = categories.find((c) => c.name === '발표')!;
  // 한 회사에 프로젝트 8개를 연결하고 각 프로젝트에 사용 기술 하나를 잇는다.
  for (let team = 0; team < 4; team++) {
    const year = 2024 - team;
    const company = `가상상점 ${team + 1}`;
    const draft: CareerDraft = {
      items: [{ kind: 'experience', name: company, detail: `${year}.01 ~ ${year}.12\n정산팀 개발자` }],
      links: [],
    };
    for (let n = 1; n <= 8; n++) {
      const id = String(team * 8 + n).padStart(2, '0');
      const project = draft.items.length;
      draft.items.push(
        {
          kind: 'projects',
          name: `정산 도구 ${id}`,
          detail: `${year}.01 ~ ${year}.10\n주문과 환불을 집계했습니다.\n${id === '32' ? evidence : '입금 내역을 대조했습니다.'}`,
        },
        { kind: 'skills', name: id === '32' ? lastSkill : `분석 도구 ${id}`, detail: '보고서를 만들 때 사용했습니다.' },
      );
      draft.links.push({ from: 0, to: project, label: '수행' }, { from: project, to: project + 1, label: '사용 기술' });
    }
    if (team === 0) {
      draft.items.push(
        { kind: 'certifications', name: '가상 자격', detail: '2019.02 취득. 만료일 2021.02.' },
        { kind: 'education', name: '예시대학교', detail: '컴퓨터공학과' },
        { kind: talks.id, name: '개발자 모임', detail: '정산 장애 대응 사례 발표' },
      );
    }
    await expect(await request.post('/api/career/memos', { data: { text: company, draft } })).toBeOK();
  }
}

test('많은 기록에서 분류, 검색, 수정 흐름이 한 화면에 이어진다', async ({ app, page, request }) => {
  await seedPortfolio(request);
  await app.open('#/profile');
  const records = page.getByRole('region', { name: '저장한 기록' });
  const overview = records.getByRole('region', { name: '포트폴리오 요약' });
  const recordsBox = await records.boundingBox();
  const overviewBox = await overview.boundingBox();
  expect(recordsBox).not.toBeNull();
  expect(overviewBox).not.toBeNull();
  expect(Math.abs(overviewBox!.x - recordsBox!.x)).toBeLessThanOrEqual(1);
  expect(overviewBox!.width).toBeGreaterThan(recordsBox!.width * 0.95);
  await expect(records.getByRole('listitem')).toHaveCount(71);
  await expect(records.getByText('기록 71건')).toBeVisible();
  await records
    .getByRole('group', { name: '분류별 보기' })
    .getByRole('button', { name: /^스펙 34\s*건$/ })
    .click();
  await expect(records.getByRole('listitem')).toHaveCount(34);
  await expect(records.getByRole('button', { name: lastSkill, exact: true })).toHaveCount(1);
  await records
    .getByRole('group', { name: '분류별 보기' })
    .getByRole('button', { name: /^프로젝트 32\s*건$/ })
    .click();
  await records.getByLabel('기록 검색').fill('중복 요청');
  await expect(records.getByText('기록 1건')).toBeVisible();
  const item = records.getByRole('button', { name: lastProject, exact: true });
  await expect(item).toHaveCount(1);
  await item.click();
  const dialog = page.getByRole('dialog', { name: '경력 기록 수정' });
  await expect(dialog.getByLabel('세부 내용')).toContainText(evidence);
  await dialog.getByLabel('코멘트', { exact: true }).fill('지원서에 쓸 핵심 결과');
  await dialog.getByRole('button', { name: '저장', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(records.getByText('코멘트 · 지원서에 쓸 핵심 결과')).toBeVisible();
  await app.expectAccessible();
});

test('작은 화면에서 기록을 검색하고 관계 범위로 이동해도 화면이 밀리지 않는다', async ({ app, page, request }) => {
  await seedPortfolio(request);
  await page.setViewportSize({ width: 320, height: 760 });
  await app.open('#/profile');
  const records = page.getByRole('region', { name: '저장한 기록' });
  await records.getByRole('combobox', { name: '분류' }).selectOption('projects');
  await records.getByLabel('기록 검색').fill(lastProject);
  await expect(records.getByRole('listitem')).toHaveCount(1);
  const item = records.getByRole('button', { name: lastProject, exact: true });
  await expect(item).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await item.click();
  const dialog = page.getByRole('dialog', { name: '경력 기록 수정' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '취소', exact: true }).click();
  await records.getByLabel('기록 검색').clear();
  await expect(records.getByRole('listitem')).toHaveCount(32);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
