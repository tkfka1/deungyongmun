import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { CareerIntake } from '../../shared/careerIntake.js';
import { createApp } from '../app.js';
import { Store } from '../db.js';
import { startMuseSetup } from '../onboarding/index.js';
import type { ProfilePlan } from '../profileEnrollment.js';
import { ProfileHub } from '../profiles.js';
import { careerGraph, profileGraph, saveCategory, saveItem, saveMemo } from './graph.js';
import { getIntake, updateIntake } from './intake.js';

function setup(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'dym-intake-'));
  const config = { host: '127.0.0.1', account: null, dataDir };
  const pdf = { render: async () => Buffer.from('') };
  const store = Store.open(dataDir);
  t.after(() => {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const events: string[] = [];
  const app = createApp({ config, store, pdf, publish: (event) => events.push(event) });
  const request = (body?: unknown) =>
    app.request('http://127.0.0.1/api/career/intake', {
      method: body === undefined ? 'GET' : 'PUT',
      headers: { host: '127.0.0.1', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const read = async (): Promise<CareerIntake> => {
    const res = await request();
    assert.equal(res.status, 200);
    return res.json();
  };
  const answer = async (state: CareerIntake, fields: object): Promise<CareerIntake> => {
    const res = await request({ expectedRevision: state.revision, ...fields });
    assert.equal(res.status, 200);
    return res.json();
  };
  return { store, config, pdf, events, request, read, answer, path: `${store.path}.career.lbug` };
}

test('한 번에 한 질문씩 답하고 신입은 프로젝트부터 시작한다. 건너뛴 목록 전체를 다시 설정할 수 있다', async (t) => {
  const { store, path, read, answer, events } = setup(t);
  const start = await read();
  assert.deepEqual(start.next, { topic: 'role', question: '어떤 직무로 지원하고 싶으세요?' });
  assert.deepEqual(start, getIntake(store));
  assert.equal(store.db.prepare("SELECT value FROM app_settings WHERE key='career.intake'").get(), undefined);
  const role = await answer(start, { role: '  서버 개발  ' });
  assert.equal(role.role, '서버 개발');
  assert.equal(role.next?.topic, 'location');
  const location = await answer(role, { location: '원격 근무' });
  assert.equal(location.next?.topic, 'level');
  const entry = await answer(location, { level: 'entry' });
  assert.equal(entry.next?.topic, 'projects');
  const skipped = await answer(entry, { skipped: ['projects', 'skills', 'education'] });
  assert.equal(skipped.next?.topic, 'certifications');
  const done = await answer(skipped, { skipped: [...skipped.skipped, 'certifications'] });
  assert.equal(done.next, null);
  assert.deepEqual(done, await read());
  const experienced = await answer(done, { skipped: [], level: 'experienced' });
  assert.equal(experienced.next?.topic, 'experience');
  assert.equal(experienced.role, role.role);
  assert.equal(experienced.location, location.location);
  assert.equal((await answer(experienced, { role: '' })).next?.topic, 'role');
  assert.deepEqual(events, Array(7).fill('career.updated'));
  assert.equal(existsSync(path), false);
});

test('입력을 엄격히 검증하고 다른 연결에서 먼저 저장한 응답은 덮어쓰지 않는다', async (t) => {
  const { config, request, events, read } = setup(t);
  const initial = await read();
  const expectedRevision = initial.revision;
  assert.equal((await request({ role: '개발' })).status, 400);
  for (const patch of [
    {},
    { expectedRevision: '', level: 'entry' },
    { role: '개발', confirmed: true },
    { next: null },
    { role: null },
    { role: '개발\n설계' },
    { location: '서울\r' },
    { role: '가'.repeat(101) },
    { location: '가'.repeat(101) },
    { location: '부산\u2028서울' },
    { level: 'junior' },
    { skipped: 'role' },
    { skipped: ['custom'] },
    { skipped: ['role', 'role'] },
  ]) {
    assert.equal((await request({ expectedRevision, ...patch })).status, 400);
  }
  assert.deepEqual(await read(), initial);
  const other = Store.open(config.dataDir);
  const saved = updateIntake(other, { expectedRevision, role: '가'.repeat(100) });
  other.close();
  assert.ok(!('error' in saved));
  assert.notEqual(saved.revision, expectedRevision);
  assert.equal((await request({ expectedRevision, location: '부산' })).status, 409);
  assert.deepEqual(await read(), saved);
  assert.deepEqual(events, []);
});

test('현재 경력과 프로젝트에서 설명이 빠진 항목을 묻고, 코멘트와 원문은 질문과 버전에서 제외한다', async (t) => {
  const { store, path, read, answer, request } = setup(t);
  const job = { categoryId: 'experience', name: '테스트 회사', comment: '개인 코멘트' };
  const ids = careerGraph(path, (conn) => {
    saveCategory(conn, 'experience', '직장');
    const employer = saveItem(conn, undefined, { ...job, detail: '수정 전 원문' });
    const project = saveItem(conn, undefined, { categoryId: 'projects', name: '작업', comment: '비공개' });
    saveMemo(conn, '메모 원문', {
      items: ['skills', 'education', 'certifications'].map((kind) => ({ kind, name: kind, detail: '' })),
      links: [],
    });
    return { employer, project };
  });
  const employer = profileGraph(store.path).items.find((item) => item.id === ids.employer)!;
  careerGraph(path, (conn) => saveItem(conn, employer, { ...job, detail: '' }));
  const graph = profileGraph(store.path);
  const state = await answer(await read(), { role: '개발', location: '서울' });
  assert.equal(state.level, '');
  assert.equal(state.next?.topic, 'experience');
  assert.equal(state.next?.itemId, ids.employer);
  assert.match(state.next?.question ?? '', /업무.*결과/);
  assert.doesNotMatch(JSON.stringify(state), /코멘트|원문|비공개|comment|originalDetail/);
  assert.deepEqual(profileGraph(store.path), graph);
  const edited = graph.items.find((item) => item.id === ids.employer)!;
  careerGraph(path, (conn) => saveItem(conn, edited, { ...job, comment: '추가 코멘트' }));
  assert.deepEqual(await read(), state);
  careerGraph(path, (conn) => saveItem(conn, edited, { ...job, detail: '신규 배포 절차를 정리했습니다.' }));
  const project = await read();
  assert.equal(project.next?.topic, 'projects');
  assert.equal(project.next?.itemId, ids.project);
  assert.match(project.next?.question ?? '', /맡은 일.*결과/);
  assert.equal((await request({ expectedRevision: state.revision, skipped: ['experience'] })).status, 409);
  assert.equal((await answer(project, { skipped: ['projects'] })).next, null);
  const item = graph.items.find((record) => record.id === ids.project)!;
  careerGraph(path, (conn) => saveItem(conn, item, { ...item, detail: '검증을 자동화했습니다.' }));
  assert.equal((await answer(await read(), { skipped: [] })).next, null);
});

test('복사본에 인터뷰 답변을 보존하고, 원본과 별도로 수정하며 기본 정보와 연결 설정은 유지한다', async (t) => {
  const { config, pdf, store, read, answer } = setup(t);
  const hub = new ProfileHub({ config, pdf, store, createApp: (s) => createApp({ config, pdf, store: s }) });
  try {
    store.seedIfEmpty();
    startMuseSetup(store.db);
    store.db.prepare("INSERT INTO app_settings VALUES ('profile.basics', ?)").run('{"name":"테스트","links":[]}');
    const settings = () => store.db.prepare("SELECT * FROM app_settings WHERE key <> 'career.intake' ORDER BY key").all();
    const before = { settings: settings(), documents: store.listResumes() };
    const source = await answer(await read(), { role: '개발', skipped: ['location'] });
    // Muse가 필요한 모드라 복사본은 Muse 토큰 교환이 만든다. 그 마지막 단계만 직접 부른다.
    const internals = hub as unknown as {
      plan(body: object, sourceId?: string): ProfilePlan | { error: string };
      createProfile(plan: ProfilePlan, saveGrant?: () => void): void;
    };
    const plan = internals.plan({ name: '복사본' }, 'default');
    assert.ok(!('error' in plan));
    internals.createProfile(plan, () => {});
    const copy = hub.storeFor(plan.id);
    const state = getIntake(copy);
    assert.deepEqual(state, { ...source, revision: state.revision });
    assert.notEqual(state.revision, source.revision);
    const stale = updateIntake(copy, { expectedRevision: source.revision, role: '기획' });
    assert.ok('error' in stale && stale.status === 409);
    const changed = updateIntake(copy, { expectedRevision: state.revision, role: '기획' });
    assert.ok(!('error' in changed) && changed.role === '기획');
    assert.deepEqual(await read(), source);
    assert.deepEqual({ settings: settings(), documents: store.listResumes() }, before);
  } finally {
    hub.close();
  }
});
