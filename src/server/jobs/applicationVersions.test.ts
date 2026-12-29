import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { Resume } from '../../shared/resume.js';
import { Store } from '../db.js';
import { createJobsModule } from './index.js';
import { JobsRepo, migrateJobs } from './repo.js';

const data = (headline: string): Resume => ({ version: 1, basics: { name: '가상 지원자', headline, links: [] }, sections: [] });

function setup(t: TestContext, legacy = false) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { db } = store;
  const repo = new JobsRepo(db);
  function job(title: string) {
    const result = repo.insert({
      company: '가상 회사',
      title,
      source: 'manual',
      sourceId: null,
      url: null,
      experience: null,
      description: '시험용',
      location: null,
      fitScore: null,
    });
    assert.equal(result.kind, 'added');
    return result.job.id;
  }
  if (legacy) {
    // 버전 기능이 없던 네 테이블만 있는 프로필에서 시작한다.
    const schema = new Store(':memory:');
    migrateJobs(schema.db);
    for (const row of schema.db
      .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name IN ('jobs','job_resumes','job_documents','applications')")
      .all()) {
      db.exec(String(row.sql));
    }
    schema.close();
    const id = job('기존 공고');
    repo.linkResume(id, store.createResume('기존 문서', data('기존 소개')).id);
    db.prepare(`INSERT INTO applications (id,job_id,company,title,status,note,created_at,updated_at)
      VALUES ('legacy',?,'가상 회사','기존 공고','1차 면접','기록 유지','2025-11-01','2025-11-05')`).run(id);
  }
  migrateJobs(db);
  const app = createJobsModule().routes({
    store,
    db,
    config: { host: 'localhost', account: null, dataDir: ':memory:' },
    ai: { complete: async () => assert.fail('버전 보관에 AI를 호출하지 않는다') },
    pdf: { render: async (html) => Buffer.from(html) },
  });
  const apply = async (jobId: string) => {
    const response = await app.request('/applications', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId }) });
    assert.equal(response.status, 201);
    return (await response.json()).id as string;
  };
  const versions = async (id: string) => {
    const response = await app.request(`/applications/${id}/versions`);
    assert.equal(response.status, 200);
    return response.json() as Promise<
      { version: number; resumeId: string; title: string; documentType: string; createdAt: string; hasSubmissionPdf: boolean }[]
    >;
  };
  const save = (id: string, resumeId: string) =>
    app.request(`/applications/${id}/versions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ resumeId }) });
  const pdf = async (id: string, version: number) => {
    const response = await app.request(`/applications/${id}/versions/${version}/pdf`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    return Buffer.from(await response.arrayBuffer());
  };
  return { store, repo, job, app, apply, versions, save, pdf };
}

test('공고에 연결된 대표 이력서와 기본 유형 문서만 한 번씩 지원 기록에 담는다', async (t) => {
  const { store, repo, job, app, apply, versions } = setup(t);
  const id = job('서버 개발');
  store.renameDocumentType('이력서', '기본 양식');
  const primary = store.createResume('주요 경력', data('대표'), '지원 양식');
  const extra = store.createResume('상세 경력', data('상세'));
  const letter = store.createResume('자기소개서', data('소개'), '자기소개서');
  repo.attachDocument(id, primary.id);
  repo.setPrimaryDocument(id, primary.id);
  repo.attachDocument(id, extra.id);
  repo.attachDocument(id, letter.id);
  store.createResume('연결하지 않은 문서', data('일반'));
  const application = await apply(id);
  const rows = await versions(application);
  assert.deepEqual(
    rows.map((row) => row.version),
    [1, 2],
  );
  for (const record of [primary, extra]) {
    const row = rows.find((entry) => entry.resumeId === record.id);
    assert.ok(row && Number.isFinite(Date.parse(row.createdAt)));
    assert.equal(row.title, record.title);
    assert.equal(row.documentType, record.documentType);
    assert.equal(row.hasSubmissionPdf, false);
    assert.ok(!('data' in row));
  }
  repo.updateApplication(application, { status: '서류 제출', note: '메모만 수정' });
  store.updateResume(letter.id, letter.title, data('새 소개'));
  assert.deepEqual(await versions(application), rows);
  const [summary] = await (await app.request('/applications')).json();
  assert.equal(summary.versionCount, 2);
});

test('지원 뒤에 연결한 이력서의 변경 내역은 연결을 유지한 공고에만 남는다', async (t) => {
  const { store, repo, job, app, apply, versions } = setup(t);
  const first = job('첫 공고');
  const second = job('다른 공고');
  const a = await apply(first);
  const b = await apply(second);
  const record = store.createResume('공통 문서', data('첫 소개'));
  assert.deepEqual(await versions(a), []);
  repo.attachDocument(first, record.id);
  repo.linkResume(second, record.id);
  repo.detachDocument(second, record.id);
  store.db.exec('BEGIN IMMEDIATE');
  store.updateResume(record.id, record.title, data('취소한 변경'));
  store.db.exec('ROLLBACK');
  store.updateResume(record.id, record.title, data('수정한 소개'));
  store.updateResume(record.id, record.title, data('수정한 소개'));
  assert.deepEqual(
    (await versions(a)).map((row) => row.version),
    [1, 2],
  );
  assert.deepEqual(
    (await versions(b)).map((row) => row.version),
    [1],
  );
  const read = async (id: string, version: number) => (await app.request(`/applications/${id}/versions/${version}`)).json();
  assert.deepEqual((await read(a, 1)).data, record.data);
  assert.deepEqual((await read(a, 2)).data, data('수정한 소개'));
  assert.deepEqual((await read(b, 1)).data, record.data);
  const otherProfile = setup(t);
  assert.equal((await otherProfile.app.request(`/applications/${a}/versions/1`)).status, 404);
  for (const path of [`${b}/versions/2`, `${b}/versions/2/pdf`, `${a}/versions/0`, `${a}/versions/1abc`, 'unknown/versions']) {
    assert.equal((await app.request(`/applications/${path}`)).status, 404, path);
  }
});

test('제출용 PDF와 수정한 편집본을 구분해 보존하고 원본과 공고를 지워도 각 버전을 열 수 있다', async (t) => {
  const { store, repo, job, app, apply, versions, save, pdf } = setup(t);
  const id = job('플랫폼 개발');
  const record = store.createResume('제출 문서', data('기존 소개'));
  repo.linkResume(id, record.id);
  const first = Buffer.from('%PDF-1.4\nFirst\n%%EOF');
  const second = Buffer.from('%PDF-1.4\nReplacement\n%%EOF');
  store.saveSubmissionPdf(record.id, 'resume.pdf', first);
  const application = await apply(id);
  store.updateResume(record.id, record.title, data('새로운 소개'));
  // 서버를 다시 시작해도 기존 첨부 파일을 새 편집본 위에 덧붙이지 않는다.
  migrateJobs(store.db);
  assert.equal((await save(application, record.id)).status, 409);
  repo.detachDocument(id, record.id);
  repo.linkResume(id, record.id);
  assert.equal((await versions(application)).length, 2);
  store.saveSubmissionPdf(record.id, 'resume.pdf', second);
  store.saveSubmissionPdf(record.id, 'resume.pdf', second);
  const rows = await versions(application);
  assert.deepEqual(
    rows.map((row) => [row.version, row.hasSubmissionPdf]),
    [
      [1, true],
      [2, false],
      [3, true],
    ],
  );
  store.db.prepare('DELETE FROM resumes WHERE id = ?').run(record.id);
  repo.delete(id);
  assert.deepEqual(await versions(application), rows);
  assert.deepEqual(await pdf(application, 1), first);
  assert.match((await pdf(application, 2)).toString(), /새로운 소개/);
  assert.deepEqual(await pdf(application, 3), second);
  assert.equal((await app.request(`/applications/${application}`, { method: 'DELETE' })).status, 204);
  for (const suffix of ['', '/2', '/1/pdf']) assert.equal((await app.request(`/applications/${application}/versions${suffix}`)).status, 404);
});

test('문서 유형만 이력서로 바꾸면 첫 버전을 만들고, 연결을 끊은 사이에 교체한 PDF도 다시 연결할 때 담는다', async (t) => {
  const { store, repo, job, apply, versions, pdf } = setup(t);
  const id = job('서비스 개발');
  const record = store.createResume('분류 변경', data('동일한 편집본'), '자기소개서');
  repo.attachDocument(id, record.id);
  const application = await apply(id);
  const first = Buffer.from('%PDF-1.4\nBefore\n%%EOF');
  const second = Buffer.from('%PDF-1.4\nAfter\n%%EOF');
  store.saveSubmissionPdf(record.id, 'resume.pdf', first);
  assert.deepEqual(await versions(application), []);
  store.updateResume(record.id, record.title, record.data, '이력서');
  assert.deepEqual(await pdf(application, 1), first);
  repo.detachDocument(id, record.id);
  store.saveSubmissionPdf(record.id, 'resume.pdf', second);
  assert.equal((await versions(application)).length, 1);
  repo.attachDocument(id, record.id);
  assert.deepEqual(await pdf(application, 2), second);
  repo.detachDocument(id, record.id);
  repo.attachDocument(id, record.id);
  assert.equal((await versions(application)).length, 2);
});

test('기존 지원 기록의 이력서를 한 번만 가져오고 단계와 메모, 수정 시각은 유지한다', async (t) => {
  const { store, repo, versions } = setup(t, true);
  const rows = await versions('legacy');
  assert.deepEqual(
    rows.map((row) => [row.version, row.title]),
    [[1, '기존 문서']],
  );
  migrateJobs(store.db);
  assert.deepEqual(await versions('legacy'), rows);
  const legacy = repo.getApplication('legacy');
  assert.equal(legacy?.status, '1차 면접');
  assert.equal(legacy.note, '기록 유지');
  assert.equal(legacy.updatedAt, '2025-11-05');
});

test('공고가 없는 과거 지원 기록에는 선택한 시점의 문서만 복사하고 이후 편집은 자동으로 반영하지 않는다', async (t) => {
  const { app, store, versions, save, pdf } = setup(t);
  const headers = { 'content-type': 'application/json' };
  const created = await app.request('/applications', {
    method: 'POST',
    headers,
    body: JSON.stringify({ company: '가상 회사', title: '과거 지원', status: '보관' }),
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const record = store.createResume('보관함 문서', data('이전 소개'));
  const letter = store.createResume('보관함 자기소개서', data('소개'), '자기소개서');
  assert.equal((await save(id, 'missing')).status, 400);
  assert.equal((await save(id, letter.id)).status, 400);
  assert.equal((await save('missing', record.id)).status, 404);
  assert.deepEqual(await versions(id), []);
  const saved = await save(id, record.id);
  assert.equal(saved.status, 201);
  const result = await saved.json();
  assert.deepEqual(result, await (await app.request(`/applications/${id}`)).json());
  assert.equal(result.status, '보관');
  assert.equal(result.jobId, null);
  assert.deepEqual(result.linkedResumeIds, []);
  assert.equal(result.versions.length, 1);
  assert.equal(result.versions[0].resumeId, record.id);
  assert.equal((await save(id, record.id)).status, 409);
  store.updateResume(record.id, record.title, data('새 소개'));
  const bytes = Buffer.from('%PDF-1.4\nNew\n%%EOF');
  store.saveSubmissionPdf(record.id, 'resume.pdf', bytes);
  assert.deepEqual(await versions(id), result.versions);
  assert.match((await pdf(id, 1)).toString(), /이전 소개/);
  assert.equal((await save(id, record.id)).status, 201);
  assert.equal((await save(id, record.id)).status, 409);
  assert.deepEqual(await pdf(id, 2), bytes);
});
