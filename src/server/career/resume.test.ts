import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { CareerGraph } from '../../shared/career.js';
import type { Resume } from '../../shared/resume.js';
import { careerMaterial } from '../ai/careerMaterial.js';
import { createApp } from '../app.js';
import { Store } from '../db.js';
import { careerGraph, profileGraph, saveItem } from './graph.js';
import { addCareerItems } from './resume.js';

const marker = /검토전용|개인 메모|출처:|자격 번호|비공개/u;
const publicWork = 'https://example.org/work';
const source: Resume = {
  version: 1,
  basics: { name: '예시', links: [publicWork] },
  sections: [
    {
      id: 'general',
      kind: 'projects',
      title: '프로젝트',
      entries: [
        {
          id: 'prior',
          title: '이전 프로젝트',
          bullets: [
            { id: 'original', text: publicWork },
            { id: 'content', text: '정산 작업 개선' },
            { id: 'label', text: '[개인 메모]' },
            { id: 'private', text: '검토전용 문장' },
          ],
        },
      ],
    },
  ],
};

test('경력과 이력서를 AI가 참고할 때 제목·분류·연결·여러 줄 메모를 걸러내고 원본을 유지한다', () => {
  const record = {
    id: 'project',
    kind: 'projects' as const,
    categoryId: 'projects',
    categoryName: '프로젝트 · 출처: 검토전용',
    name: '정산 서버 [개인 메모] 검토전용',
    comment: '검토전용',
    originalDetail: '검토전용',
    detail: '정산 자동화. 출처: 검토전용\n자격 번호: 검토전용',
  };
  const graph: CareerGraph = {
    categories: [],
    items: [
      record,
      { ...record, id: 'tool', name: 'Kotlin', kind: 'skills', categoryId: 'skills', categoryName: '기술', detail: '' },
      { ...record, id: 'hidden', name: '[비공개] 검토전용', detail: '공개 금지 항목' },
    ],
    links: [
      { from: 'project', to: 'tool', label: '사용 기술 · 내부 메모: 검토전용' },
      { from: 'project', to: 'hidden', label: '공개 금지 항목 연결' },
      { from: 'tool', to: 'project', label: '개인 메모: 검토전용' },
    ],
  };
  const original = structuredClone({ graph, source });
  const result = careerMaterial(graph, '정산', null, source);
  assert.doesNotMatch(result, marker);
  assert.doesNotMatch(result, /공개 금지 항목/);
  assert.match(result, /정산 작업 개선/);
  assert.deepEqual(JSON.parse(result).career[0], ['프로젝트', '정산 서버', '', '정산 자동화.', '사용 기술 → Kotlin']);
  const merged = addCareerItems(source, graph.items);
  assert.deepEqual(merged.sections[0].entries[0], source.sections[0].entries[0]);
  assert.deepEqual(merged.basics.links, [publicWork]);
  assert.doesNotMatch(JSON.stringify(merged.sections[0].entries.slice(1)), marker);
  assert.deepEqual({ graph, source }, original);
});

test('직접 만든 이력서, 공고 추천·선택, 채팅과 PDF 출력에서 경력의 비공개 정보가 제외된다', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'dym-output-'));
  const store = Store.open(dataDir);
  t.after(() => {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  let prompt = '',
    html = '';
  const app = createApp({
    config: { host: '127.0.0.1', dataDir, account: null },
    store,
    pdf: {
      render: async (input) => {
        html = input;
        return Buffer.from('test');
      },
    },
    ai: {
      complete: async (input) => {
        prompt = input.prompt;
        return { text: '검사 완료', providerId: 'test', model: null };
      },
    },
  });
  const req = (path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
    app.request(`http://127.0.0.1:4747/api/${path}`, {
      method,
      headers: { host: '127.0.0.1:4747', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const style = { name: '예시', email: 'applicant@example.org', links: [publicWork] };
  assert.equal((await req('onboarding/profile', style, 'PUT')).status, 200);
  const [id, hidden] = careerGraph(`${store.path}.career.lbug`, (c) => [
    saveItem(c, undefined, {
      categoryId: 'projects',
      name: '정산 자동화',
      comment: '검토전용 코멘트',
      detail: 'Kotlin으로 정산 작업 8분 단축. 출처: 검토전용\n개인 메모: 검토전용\n자격 번호: 검토전용\n배포 자동화',
      period: { start: '2022-01', end: '2023-01', ongoing: false },
    }),
    saveItem(c, undefined, { categoryId: 'projects', name: '[비공개] 검토전용', comment: '', detail: 'Kotlin 검토전용' }),
  ]);
  const original = profileGraph(store.path);
  assert.equal((await req('career/resume', { ids: [hidden] })).status, 422);
  assert.equal(store.listResumes().length, 0);
  const job = await (await req('jobs', { company: '가상 기업', title: '서버 개발자', description: 'Kotlin 경험' })).json();
  const results = await (await req(`jobs/${job.id}/career-recommendations`)).json();
  assert.deepEqual(
    results.map((item: { id: string }) => item.id),
    [id],
  );
  assert.doesNotMatch(JSON.stringify(results), marker);
  const path = `jobs/${job.id}/resume`;
  const generated = await (await req(path, {})).json();
  const generatedData = store.getResume(generated.resumeId)!.data;
  assert.match(JSON.stringify(generatedData), /8분 단축/);
  assert.doesNotMatch(JSON.stringify(generatedData), marker);
  const updated = await req(path, { careerIds: [id], careerDrafts: [{ id, detail: '별도 검토 후 추가한 성과. 출처: 검토전용' }] });
  assert.equal(updated.status, 200);
  const updatedData = store.getResume(generated.resumeId)!.data;
  assert.match(JSON.stringify(updatedData), /추가한 성과/);
  assert.doesNotMatch(JSON.stringify(updatedData), marker);
  const direct = await (await req('career/resume', {})).json();
  assert.deepEqual(direct.data.basics, style);
  assert.equal((await req(`resumes/${direct.id}/pdf`)).status, 200);
  assert.match(html, /8분 단축/);
  assert.match(html, /배포 자동화/);
  assert.match(html, /2022\.01 ~ 2023\.01/);
  assert.ok(html.includes(publicWork));
  assert.doesNotMatch(html, marker);
  assert.equal((await req(`ai/resumes/${direct.id}/chat`, { message: '정산 경험을 정리해 주세요.' })).status, 200);
  assert.match(prompt, /<source_material>/);
  assert.match(prompt, /8분 단축/);
  assert.doesNotMatch(prompt, marker);
  assert.deepEqual(profileGraph(store.path), original);
});
