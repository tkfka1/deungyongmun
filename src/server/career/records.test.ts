import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Connection, Database } from '@ladybugdb/core';
import type { CareerGraph } from '../../shared/career.js';
import { Store } from '../db.js';
import { copyCareerGraph, profileGraph } from './graph.js';
import { careerModule } from './index.js';

function setup(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'dym-records-'));
  const store = Store.open(dataDir);
  t.after(() => {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const events: string[] = [];
  const app = careerModule.routes({
    store,
    db: store.db,
    config: { host: '127.0.0.1', account: null, dataDir },
    ai: {
      complete: async () => {
        throw new Error('직접 입력에 AI를 사용하지 않습니다.');
      },
    },
    publish: (_event, value) => events.push(value.id ?? ''),
  });
  const post = async (path: string, body: unknown, status = 200): Promise<CareerGraph> => {
    const response = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, status);
    return response.json();
  };
  const get = () => profileGraph(store.path);
  return { path: store.path, get, post, events };
}

const job = { categoryId: 'experience', name: '테스트 회사', comment: '' };
const project = { categoryId: 'projects', name: '결제 API', comment: '확인할 내용' };

test('경력 직접 입력, 기간과 세부 내용 수정, 원문 복원, 프로필 복사', async (t) => {
  const { path, get, post, events } = setup(t);
  const period = { start: '2024-02-29', end: '', ongoing: true };
  const initial = await post('/items', { ...job, detail: '처음 내용', period }, 201);
  assert.deepEqual(get(), initial);
  const { id } = initial.items[0];
  assert.deepEqual(events, [id]);
  assert.equal(initial.items[0].originalDetail, undefined);
  assert.deepEqual(initial.items[0].period, period);
  const url = `/items/${id}`;
  const changed = { start: '2024', end: '2025-02', ongoing: false };
  await post(url, { ...job, detail: '수정 내용', period: changed });
  const saved = await post(url, { ...job, comment: '기존 양식으로 수정' });
  assert.equal(saved.items[0].detail, '수정 내용');
  assert.equal(saved.items[0].originalDetail, '처음 내용');
  assert.deepEqual(saved.items[0].period, changed);
  const copy = `${path}-copy`;
  assert.equal(profileGraph(copy).items.length, 0);
  copyCareerGraph(path, copy);
  const hidden = { start: '', end: '', ongoing: false };
  await post(url, { ...job, period: hidden });
  assert.deepEqual(get().items[0].period, hidden);
  const blank = await post(url, { ...job, detail: '', period: null });
  assert.equal(blank.items[0].detail, '');
  assert.equal(blank.items[0].originalDetail, '처음 내용');
  assert.equal(blank.items[0].period, undefined);
  const restored = await post(url, { ...job, detail: null });
  assert.equal(restored.items[0].detail, '처음 내용');
  assert.equal(restored.items[0].originalDetail, undefined);
  assert.deepEqual(profileGraph(copy), saved);
});

test('직접 입력한 연결을 교체할 때 다른 기록에서 들어오는 관계를 유지하고 잘못된 수정은 전체 거절한다', async (t) => {
  const { post, get, events } = setup(t);
  const p = (await post('/items', project, 201)).items[0];
  const employer = await post('/items', { ...job, links: [{ to: p.id, label: '수행' }] }, 201);
  const other = employer.items.find((item) => item.id !== p.id)!;
  const url = `/items/${p.id}`;
  const to = other.id;
  const both = await post(url, {
    ...project,
    links: [
      { to, label: '관련' },
      { to, label: '소속' },
    ],
  });
  assert.equal(both.links.length, 3);
  const saved = await post(url, { ...project, links: [{ to, label: '소속' }] });
  assert.equal(saved.links.length, 2);
  assert.deepEqual(await post(url, project), saved);
  const published = events.length;
  for (const patch of [
    { links: [{ to: p.id, label: '자기 자신' }] },
    { links: [{ to: 'unknown', label: '존재하지 않음' }] },
    {
      links: [
        { to, label: 'Project' },
        { to, label: ' PROJECT ' },
      ],
    },
    { links: [{ to, label: ' ' }] },
    { detail: 'a'.repeat(8001) },
    { period: { start: '2025-02-29', end: '', ongoing: false } },
    { period: { start: '2025-09', end: '2025-08-30', ongoing: false } },
    { period: { start: '2020', end: '2021', ongoing: true } },
    { period: { start: '', end: '2024-13', ongoing: false } },
  ]) {
    await post(url, { ...project, name: '수정 시도', ...patch }, 400);
  }
  await post('/items/missing', project, 404);
  await post('/items', { ...project, name: '결제  api' }, 409);
  await post(url, job, 409);
  assert.equal(events.length, published);
  assert.deepEqual(get(), saved);
  const period = { start: '', end: '2024-10-09', ongoing: false };
  const cleared = await post(url, { ...project, links: [], period });
  assert.deepEqual(cleared.links, employer.links);
  assert.deepEqual(cleared.items.find((item) => item.id === p.id)?.period, period);
});

test('메모 추가와 이름 변경 시 수정본과 원문을 섞지 않는다', async (t) => {
  const { post } = setup(t);
  const memo = (detail: string, name: string) => post('/memos', { text: detail, draft: { items: [{ kind: 'projects', name, detail }], links: [] } }, 201);
  const { id } = (await memo('원래 내용', project.name)).items[0];
  const renamed = { ...project, name: '정산 API' };
  await post(`/items/${id}`, { ...renamed, detail: '수정본' });
  const combined = await memo('2024.01 새로운 내용', renamed.name);
  assert.equal(combined.items.length, 1);
  assert.equal(combined.items[0].detail, '수정본');
  assert.equal(combined.items[0].originalDetail, '2024.01 새로운 내용\n원래 내용');
  const separated = await memo('이름을 다시 사용한 프로젝트', project.name);
  assert.equal(separated.items.length, 2);
  assert.equal(separated.items.find((item) => item.id !== id)?.detail, '이름을 다시 사용한 프로젝트');
});

test('예전 분류, 이름과 코멘트를 보존하면서 경력 그래프에 기간을 추가한다', async (t) => {
  const { path, get, post } = setup(t);
  const db = new Database(`${path}.career.lbug`, 64 * 1024 * 1024);
  const c = new Connection(db, 2);
  try {
    for (const query of [
      'CREATE NODE TABLE CareerItem(id STRING PRIMARY KEY, kind STRING, name STRING)',
      'CREATE NODE TABLE CareerMemo(id STRING PRIMARY KEY, text STRING)',
      'CREATE REL TABLE Describes(FROM CareerMemo TO CareerItem, detail STRING)',
      'CREATE NODE TABLE CareerItemEdit(id STRING PRIMARY KEY, categoryId STRING, name STRING, comment STRING)',
      `CREATE (m:CareerMemo {id: 'm', text: '기존 메모'})-[:Describes {detail: '원문'}]->(:CareerItem {id: 'old', kind:'skills', name:'항목'})`,
      `CREATE (:CareerItemEdit {id: 'old', categoryId:'experience', name:'이전 경력', comment:'기존 코멘트'})`,
    ]) {
      const result = c.querySync(query);
      assert(!Array.isArray(result));
      result.close();
    }
  } finally {
    c.closeSync();
    db.closeSync();
  }
  const { items } = get();
  assert.deepEqual(items[0], {
    id: 'old',
    kind: 'experience',
    categoryId: 'experience',
    categoryName: '경력',
    name: '이전 경력',
    comment: '기존 코멘트',
    detail: '원문',
  });
  const period = { start: '2023-05', end: '2024', ongoing: false };
  await post('/items/old', { ...items[0], period });
  assert.deepEqual(get().items, [{ ...items[0], period }]);
});
