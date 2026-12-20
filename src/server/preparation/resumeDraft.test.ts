import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { DraftCheckpoint, DraftPreview, RestoredDraft } from '../../shared/preparation.js';
import { Store } from '../db.js';
import { JobsRepo, migrateJobs } from '../jobs/repo.js';
import { preparationModule } from './index.js';

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'dym-resume-draft-'));
  let store = Store.open(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const published: string[] = [];
  const ai = t.mock.fn(async () => assert.fail('임시 저장과 복원에 AI를 호출하지 않습니다.'));
  function start() {
    migrateJobs(store.db);
    preparationModule.migrate(store.db);
    return preparationModule.routes({
      store,
      db: store.db,
      config: { host: '127.0.0.1', account: null, dataDir: dir },
      ai: { complete: ai },
      publish: (_, { id }) => published.push(id!),
    });
  }
  let app = start();
  function restart() {
    store.close();
    store = Store.open(dir);
    app = start();
  }
  function createJob(title: string) {
    const result = new JobsRepo(store.db).insert({
      company: '가상 기업',
      title,
      description: '가상 서비스 개발',
      source: 'manual',
      sourceId: null,
      url: null,
      experience: null,
      location: null,
      fitScore: null,
    });
    assert.equal(result.kind, 'added');
    return result.job.id;
  }
  const first = createJob('개발');
  const second = createJob('기획');
  const general = store.createResume('가상 기본 이력서', {
    version: 1,
    basics: { name: '가상 인물', links: [] },
    sections: [
      {
        id: 'project',
        kind: 'projects',
        title: '프로젝트',
        entries: [
          {
            id: 'p',
            title: '가상 서비스',
            bullets: [{ id: 'work', text: '배포 과정을 자동화했습니다.' }],
          },
        ],
      },
    ],
  });
  const post = (action: string, body: unknown = {}, job = first) =>
    app.request(`/${job}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const list = async () => (await app.request('/checkpoints')).json();
  const meta = async (job = first) => (await app.request(`/${job}/checkpoint`)).json();
  const remove = (revision: string, job = first) => app.request(`/${job}/checkpoint/${revision}`, { method: 'DELETE' });
  const close = (token: string) => app.request(`/${first}/preview/${token}`, { method: 'DELETE' });
  async function open(job = first) {
    const response = await post('preview', { kinds: ['resume', 'essay'], questions: [{ question: '프로젝트 기여', limit: 30 }] }, job);
    assert.equal(response.status, 200);
    const preview: DraftPreview = await response.json();
    const bullet = preview.documents[0].data.sections[0].entries[0].bullets[0].id;
    const essay = preview.documents[1].data.sections[0].entries[0].text!.id;
    return { preview, token: preview.token, bullet, essay };
  }
  async function persist(token: string, edits: Record<string, string>, revision?: string, job = first): Promise<DraftCheckpoint> {
    const response = await post('checkpoint', { token, edits, revision }, job);
    assert.equal(response.status, 200);
    return response.json();
  }
  async function restore(): Promise<RestoredDraft> {
    const response = await post('restore');
    assert.equal(response.status, 200);
    return response.json();
  }
  t.after(() => assert.equal(ai.mock.callCount(), 0));
  return {
    first,
    second,
    open,
    post,
    list,
    meta,
    remove,
    close,
    persist,
    restore,
    restart,
    published,
    general,
    get store() {
      return store;
    },
    get repo() {
      return new JobsRepo(store.db);
    },
  };
}

test('직접 임시 저장한 문서만 재시작 뒤 새 토큰으로 복원하고 미완성 답변과 원문을 각각 유지한다', async (t) => {
  const s = setup(t);
  const { preview, token, bullet, essay } = await s.open();
  assert.deepEqual(await s.list(), []);
  assert.equal(await s.meta(), null);
  assert.equal((await s.post('restore')).status, 404);
  const edits = { [bullet]: '  ', [essay]: '가'.repeat(10000) };
  const saved = await s.persist(token, edits);
  assert.ok(Number.isFinite(Date.parse(saved.savedAt)));
  assert.deepEqual(saved, { savedAt: saved.savedAt, revision: saved.revision, stale: false, kinds: ['resume', 'essay'] });
  assert.deepEqual(await s.meta(), saved);
  assert.deepEqual(await s.list(), [s.first]);
  assert.equal((await s.close(token)).status, 204);
  s.restart();
  assert.deepEqual(await s.meta(), saved);
  const restored = await s.restore();
  assert.notEqual(restored.preview.token, token);
  assert.deepEqual(restored, { preview: { ...preview, token: restored.preview.token }, edits, revision: saved.revision, stale: false });
  assert.equal((await s.post('save', { token })).status, 409);
  assert.equal((await s.post('save', { token: restored.preview.token })).status, 400);
  assert.equal((await s.post('save', { token: restored.preview.token, edits: { ...edits, [bullet]: '완성' } })).status, 400);
  assert.deepEqual(await s.meta(), saved);
  assert.deepEqual(s.published, []);
  assert.equal(s.repo.documentsForJob(s.first).length, 0);
});

test('다른 공고와 프로필에서 접근하지 못하고 잘못된 ID, 임의 문서, 긴 수정은 거절한다', async (t) => {
  const s = setup(t);
  const other = setup(t);
  const { token, essay } = await s.open();
  const input = { token, edits: {} };
  assert.equal((await s.post('checkpoint', input, s.second)).status, 409);
  assert.equal((await other.post('checkpoint', input)).status, 409);
  for (const body of [
    { ...input, edits: { [randomUUID()]: '없는 문장' } },
    { ...input, bundles: [] },
    { ...input, edits: { [essay]: '가'.repeat(10001) } },
    { ...input, edits: { [essay]: 5 } },
    { ...input, revision: 'invalid' },
  ])
    assert.equal((await s.post('checkpoint', body)).status, 400);
  assert.equal(await s.meta(), null);
  const saved = await s.persist(token, { [essay]: '' });
  assert.equal((await s.remove(saved.revision, s.second)).status, 409);
  assert.equal((await s.post('restore', {}, s.second)).status, 404);
  assert.equal(await s.meta(s.second), null);
  assert.deepEqual(await other.list(), []);
  assert.deepEqual(await s.meta(), saved);
});

test('같은 공고의 동시 갱신은 한 창만 성공하고 이전 버전으로 삭제하거나 확정할 수 없다', async (t) => {
  const s = setup(t);
  const { token, essay } = await s.open();
  const saved = await s.persist(token, {});
  const a = await s.restore();
  const b = await s.restore();
  assert.notEqual(a.preview.token, b.preview.token);
  const conflict = await s.post('checkpoint', { token: a.preview.token, edits: {} });
  assert.equal(conflict.status, 409);
  const next = await s.persist(a.preview.token, { [essay]: '검증 후 배포했습니다.' }, saved.revision);
  assert.notEqual(next.revision, saved.revision);
  assert.equal((await s.post('save', { token: a.preview.token, revision: saved.revision })).status, 409);
  const stale = { token: b.preview.token, revision: saved.revision, edits: {} };
  assert.equal((await s.post('checkpoint', stale)).status, 409);
  assert.equal((await s.post('save', stale)).status, 409);
  assert.equal((await s.post('save', { token })).status, 409);
  assert.equal((await s.remove(saved.revision)).status, 409);
  assert.deepEqual(await s.meta(), next);
  const response = await s.post('save', { token: a.preview.token, revision: next.revision });
  assert.equal(response.status, 201);
  const { ids } = await response.json();
  assert.deepEqual(s.published, ids);
  assert.equal(ids.length, 2);
  assert.equal(s.store.getResume(ids[1])!.data.sections[0].entries[0].text!.text, '검증 후 배포했습니다.');
  assert.equal(await s.meta(), null);
  assert.deepEqual(await s.list(), []);
  assert.equal((await s.post('checkpoint', stale)).status, 409);
  assert.equal((await s.post('restore')).status, 404);
});

test('공고나 원본이 변경된 초안은 그대로 복원하되 최신 자료로 간주하지 않는다', async (t) => {
  const s = setup(t);
  const { token, essay } = await s.open();
  const edits = { [essay]: '임시 답변' };
  const saved = await s.persist(token, edits);
  s.repo.update(s.first, { description: '모니터링' });
  assert.deepEqual(await s.meta(), { ...saved, stale: true });
  const old = await s.restore();
  assert.equal(old.stale, true);
  assert.deepEqual(old.edits, edits);
  assert.equal((await s.post('save', { token: old.preview.token, edits })).status, 409);
  assert.deepEqual(await s.list(), [s.first]);
  const fresh = await s.open();
  const current = await s.persist(fresh.token, {}, saved.revision);
  assert.equal(current.stale, false);
  s.store.updateResume(s.general.id, s.general.title, { ...s.general.data, basics: { name: '수정된 이름', links: [] } });
  assert.equal((await s.restore()).stale, true);
  assert.equal((await s.post('save', { token: fresh.token })).status, 409);
});

test('다른 미리보기를 확정해도 임시 저장이 남으며 명시적 삭제와 공고 삭제는 해당 초안만 제거한다', async (t) => {
  const s = setup(t);
  const first = await s.open();
  const second = await s.open(s.second);
  const saved = await s.persist(first.token, {});
  await s.persist(second.token, {}, undefined, s.second);
  const separate = await s.open();
  assert.equal((await s.post('save', { token: separate.token })).status, 201);
  assert.deepEqual(await s.meta(), saved);
  assert.deepEqual((await s.list()).sort(), [s.first, s.second].sort());
  assert.equal((await s.remove(saved.revision)).status, 204);
  assert.equal((await s.post('save', { token: first.token })).status, 409);
  assert.equal((await s.post('checkpoint', { token: first.token, revision: saved.revision, edits: {} })).status, 409);
  assert.deepEqual(await s.list(), [s.second]);
  assert.ok(s.repo.delete(s.second));
  assert.deepEqual(await s.list(), []);
});

test('문서 생성 도중 실패하면 임시 저장과 생성 문서를 함께 롤백하고 다시 확정할 수 있다', async (t) => {
  const s = setup(t);
  const { token } = await s.open();
  const saved = await s.persist(token, {});
  s.store.db.exec(`CREATE TRIGGER force_error BEFORE INSERT ON document_sources WHEN NEW.kind='essay'
    BEGIN SELECT RAISE(ABORT,'synthetic failure'); END`);
  const failed = await s.post('save', { token });
  assert.equal(failed.status, 500);
  assert.doesNotMatch(await failed.text(), /synthetic failure/);
  assert.deepEqual(await s.meta(), saved);
  assert.equal(s.repo.documentsForJob(s.first).length, 0);
  assert.equal(s.store.listResumes().length, 1);
  assert.deepEqual(s.published, []);
  s.store.db.exec('DROP TRIGGER force_error');
  assert.equal((await s.post('save', { token })).status, 201);
  assert.equal(await s.meta(), null);
});

test('임시 저장한 자료를 읽을 수 없어도 오류 응답과 로그에 원문을 노출하지 않는다', async (t) => {
  const s = setup(t);
  const { token } = await s.open();
  const saved = await s.persist(token, {});
  s.store.db.prepare('UPDATE draft_checkpoints SET edits=? WHERE job_id=?').run('synthetic-private-input', s.first);
  const errors = t.mock.method(console, 'error', () => {});
  const result = await s.post('restore');
  assert.equal(result.status, 500);
  assert.doesNotMatch(await result.text(), /synthetic-private-input/);
  assert.equal(errors.mock.callCount(), 0);
  assert.equal((await s.remove(saved.revision)).status, 204);
});
