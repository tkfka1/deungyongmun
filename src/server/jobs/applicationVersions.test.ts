import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { Resume } from '../../shared/resume.js';
import { Store } from '../db.js';
import { PdfUnavailableError } from '../pdf.js';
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
  const renderer = { render: async (html: string): Promise<Buffer> => Buffer.from(html) };
  const app = createJobsModule().routes({
    store,
    db,
    config: { host: 'localhost', account: null, dataDir: ':memory:' },
    ai: { complete: async () => assert.fail('버전 보관에 AI를 호출하지 않는다') },
    pdf: renderer,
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
  const detail = async (id: string) => {
    const response = await app.request(`/applications/${id}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  const submit = (id: string, body: unknown) =>
    app.request(`/applications/${id}/submission`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const select = (id: string, version: number | null, appliedAt?: string | null) => {
    const application = repo.getApplication(id);
    assert.ok(application);
    return submit(id, { version, previousVersion: application.submittedVersion, expectedUpdatedAt: application.updatedAt, appliedAt });
  };
  return { store, repo, job, app, apply, versions, save, pdf, renderer, detail, submit, select };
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

test('기존 버전 DB에 제출 기록을 추가해도 과거 지원의 제출본을 추측하거나 버전을 복제하지 않는다', async (t) => {
  const { store, repo, job, apply, detail, select, pdf } = setup(t);
  const id = job('구버전 공고');
  const record = store.createResume('기존 이력서', data('첫 소개'));
  repo.linkResume(id, record.id);
  const application = await apply(id);
  store.updateResume(record.id, record.title, data('두 번째 소개'));
  repo.updateApplication(application, { status: '1차 면접', appliedAt: '2025-01-02', note: '기존 메모' });
  const before = await detail(application);
  assert.equal(before.versions.length, 2);
  assert.equal(before.submittedVersion, null);
  store.db.exec('DROP TABLE application_submissions; DROP TABLE application_version_pdfs;');
  migrateJobs(store.db);
  migrateJobs(store.db);
  assert.deepEqual(await detail(application), before);
  assert.equal((await select(application, 1)).status, 200);
  const marked = await detail(application);
  assert.equal(marked.submittedVersion, 1);
  assert.equal(marked.status, before.status);
  assert.equal(marked.appliedAt, before.appliedAt);
  assert.equal(marked.note, before.note);
  migrateJobs(store.db);
  assert.deepEqual(await detail(application), marked);
  assert.match((await pdf(application, 1)).toString(), /첫 소개/);
});

test('CV와 Résumé로 끝나는 유형은 자동 보관하고 단어 일부만 일치한 유형은 제외한다', async (t) => {
  const { store, repo, job, apply, versions } = setup(t);
  const id = job('다국어 공고');
  const included = ['영문 CV', 'Technical CV', 'English Résumé', 'RÉSUMÉ', '영문 Resume'];
  for (const type of [...included, 'CustomResume', 'ACV', 'CV 첨부 자료', 'Résumé Notes']) {
    repo.attachDocument(id, store.createResume(type, data(type), type).id);
  }
  const rows = await versions(await apply(id));
  assert.deepEqual(rows.map((row) => row.documentType).sort(), included.sort());
});

test('제출본으로 고른 편집본은 그때 한 번만 PDF로 만들고 원본 수정과 제출 표시 해제 후에도 보존한다', async (t) => {
  const { store, repo, job, apply, app, renderer, detail, select, pdf } = setup(t);
  const id = job('개발 직군');
  const record = store.createResume('첫 이력서', data('처음 작성한 내용'));
  repo.linkResume(id, record.id);
  const application = await apply(id);
  store.updateResume(record.id, record.title, data('수정한 내용'));
  const before = await detail(application);
  assert.equal(before.submittedVersion, null);
  assert.equal(before.status, '지원 예정');
  const renders: string[] = [];
  renderer.render = async (html) => {
    renders.push(html);
    return Buffer.from(`%PDF-1.4\nRendered ${renders.length}\n%%EOF`);
  };
  const selected = await select(application, 1, '2024-02-29');
  assert.equal(selected.status, 200);
  const marked = await selected.json();
  assert.deepEqual(marked, await detail(application));
  assert.equal(marked.submittedVersion, 1);
  assert.equal(marked.appliedAt, '2024-02-29');
  assert.equal(marked.status, '서류 제출');
  assert.equal((await (await app.request('/applications')).json())[0].submittedVersion, 1);
  assert.equal(renders.length, 1);
  assert.match(renders[0], /처음 작성한 내용/);
  store.updateResume(record.id, record.title, data('제출한 뒤의 수정'));
  const later = await detail(application);
  assert.equal(later.versions.length, 3);
  assert.equal(later.submittedVersion, 1);
  const frozen = Buffer.from('%PDF-1.4\nRendered 1\n%%EOF');
  assert.deepEqual(await pdf(application, 1), frozen);
  const cleared = await select(application, null);
  assert.equal(cleared.status, 200);
  const unmarked = await cleared.json();
  assert.equal(unmarked.submittedVersion, null);
  assert.equal(unmarked.status, '서류 제출');
  assert.equal(unmarked.appliedAt, '2024-02-29');
  assert.deepEqual(await pdf(application, 1), frozen);
  assert.equal((await select(application, 1)).status, 200);
  assert.equal(renders.length, 1);
  assert.equal((await app.request(`/applications/${application}`, { method: 'DELETE' })).status, 204);
  for (const table of ['application_submissions', 'application_version_pdfs']) {
    assert.equal(store.db.prepare(`SELECT 1 FROM ${table} WHERE application_id=?`).get(application), undefined);
  }
});

test('업로드한 PDF를 제출본으로 바꿀 때 파일을 다시 만들지 않고 면접 단계와 지원일도 유지한다', async (t) => {
  const { store, repo, job, apply, renderer, detail, select, pdf } = setup(t);
  const id = job('인프라');
  const record = store.createResume('지원용 문서', data('원본'));
  repo.linkResume(id, record.id);
  const files = [Buffer.from('%PDF-1.4\nA\n%%EOF'), Buffer.from('%PDF-1.4\nB\n%%EOF')];
  store.saveSubmissionPdf(record.id, 'first.pdf', files[0]);
  const application = await apply(id);
  store.saveSubmissionPdf(record.id, 'second.pdf', files[1]);
  repo.updateApplication(application, { status: '2차 면접', appliedAt: '2025-03-01' });
  renderer.render = async () => assert.fail('첨부 파일은 원본 바이트를 사용한다');
  for (const version of [2, 1, null]) {
    const response = await select(application, version);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(result, await detail(application));
    assert.equal(result.submittedVersion, version);
    assert.equal(result.status, '2차 면접');
    assert.equal(result.appliedAt, '2025-03-01');
  }
  assert.deepEqual(await pdf(application, 1), files[0]);
  assert.deepEqual(await pdf(application, 2), files[1]);
});

test('잘못된 버전과 날짜, 다른 공고나 프로필의 버전, 오래된 화면의 요청을 거절한다', async (t) => {
  const { store, repo, job, app, apply, detail, submit, select } = setup(t);
  const id = job('첫 공고');
  repo.linkResume(id, store.createResume('문서', data('소개')).id);
  const application = await apply(id);
  const before = await detail(application);
  const body = { version: 1, previousVersion: null, expectedUpdatedAt: before.updatedAt };
  for (const invalid of [
    null,
    { version: 1, previousVersion: null },
    { version: 1, expectedUpdatedAt: before.updatedAt },
    { ...body, version: 0 },
    { ...body, version: 1.5 },
    { ...body, version: '1' },
    { ...body, previousVersion: '1' },
    { ...body, appliedAt: '2025-02-29' },
    { ...body, appliedAt: '2024-02-30' },
    { ...body, appliedAt: '2025-04-31' },
  ]) {
    assert.equal((await submit(application, invalid)).status, 400, JSON.stringify(invalid));
  }
  const invalidDate = {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ company: '가상 회사', title: '시험', appliedAt: '2025-02-29' }),
  };
  assert.equal((await app.request('/applications', { method: 'POST', ...invalidDate })).status, 400);
  assert.equal((await app.request(`/applications/${application}`, { method: 'PATCH', ...invalidDate })).status, 400);
  assert.equal((await select(application, 2)).status, 404);
  assert.equal((await select(await apply(job('별개 공고')), 1)).status, 404);
  assert.equal((await setup(t).submit(application, body)).status, 404);
  assert.equal((await submit(application, { ...body, previousVersion: 1 })).status, 409);
  assert.equal((await submit(application, { ...body, expectedUpdatedAt: '2000-01-01T00:00:00.000Z' })).status, 409);
  assert.deepEqual(await detail(application), before);
});

test('PDF 출력 실패나 출력 도중 다른 탭에서 제출본을 고른 경우 기존 선택을 덮어쓰지 않는다', async (t) => {
  const { store, repo, job, apply, renderer, detail, select } = setup(t);
  const id = job('동시 작업');
  const record = store.createResume('문서', data('첫 번째'));
  repo.linkResume(id, record.id);
  const application = await apply(id);
  store.saveSubmissionPdf(record.id, 'next.pdf', Buffer.from('%PDF-1.4\nNew\n%%EOF'));
  const before = await detail(application);
  renderer.render = async () => {
    throw new PdfUnavailableError('출력할 수 없습니다.');
  };
  assert.equal((await select(application, 1, '2025-05-01')).status, 503);
  assert.deepEqual(await detail(application), before);
  renderer.render = async () => {
    // 첫 탭의 PDF 출력이 끝나기 전에 다른 탭에서 업로드된 두 번째 버전을 선택한다.
    assert.equal((await select(application, 2, '2025-05-02')).status, 200);
    return Buffer.from('%PDF-1.4\nOld\n%%EOF');
  };
  assert.equal((await select(application, 1, '2025-05-01')).status, 409);
  const latest = await detail(application);
  assert.equal(latest.submittedVersion, 2);
  assert.equal(latest.appliedAt, '2025-05-02');
});

test('먼저 내려받은 PDF는 그대로 제출하고 출력 중 지원 기록이 삭제되면 PDF를 남기지 않는다', async (t) => {
  const { store, repo, job, apply, renderer, select, pdf } = setup(t);
  const id = job('다운로드');
  const record = store.createResume('이력서', data('첫 번째'));
  repo.linkResume(id, record.id);
  const application = await apply(id);
  const first = await pdf(application, 1);
  store.updateResume(record.id, record.title, data('두 번째'));
  renderer.render = async () => {
    repo.deleteApplication(application);
    return Buffer.from('%PDF-1.4\nNew\n%%EOF');
  };
  assert.equal((await select(application, 1)).status, 200);
  assert.deepEqual(await pdf(application, 1), first);
  assert.equal((await select(application, 2)).status, 404);
  assert.equal(store.db.prepare('SELECT 1 FROM application_version_pdfs WHERE application_id=?').get(application), undefined);
});

test('업그레이드할 때 이전 버전은 그대로 두고 누락된 영문 CV만 한 번 추가한다', async (t) => {
  const { store, repo, job, apply, versions } = setup(t);
  const id = job('이전 공고');
  const original = store.createResume('이력서', data('이전 내용'));
  repo.linkResume(id, original.id);
  const application = await apply(id);
  const before = await versions(application);
  const english = store.createResume('영문', data('영문 소개'), 'English CV');
  // 기존 DB는 이 문서 유형을 인식하지 못해서 공고 연결만 있고 버전이 없다.
  store.db.exec('DROP TRIGGER application_link_0');
  repo.attachDocument(id, english.id);
  assert.deepEqual(await versions(application), before);
  store.db.exec('DROP TABLE application_submissions; DROP TABLE application_version_pdfs;');
  migrateJobs(store.db);
  migrateJobs(store.db);
  const after = await versions(application);
  assert.deepEqual(after.slice(0, 1), before);
  assert.equal(after.length, 2);
  assert.equal(after[1].resumeId, english.id);
  assert.equal(after[1].version, 2);
});

test('지원 기록이 같은 시각에 두 번 저장돼도 이전 화면에서 제출본을 덮어쓸 수 없다', async (t) => {
  const { store, repo, job, apply, detail, submit } = setup(t);
  const id = job('동시 수정');
  repo.linkResume(id, store.createResume('이력서', data('소개')).id);
  const application = await apply(id);
  const before = await detail(application);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(before.updatedAt) });
  const edited = repo.updateApplication(application, { status: '1차 면접', appliedAt: '2024-03-09' });
  assert.ok(edited && edited.updatedAt > before.updatedAt);
  const stale = { version: 1, previousVersion: null, expectedUpdatedAt: before.updatedAt, appliedAt: '2024-03-10' };
  assert.equal((await submit(application, stale)).status, 409);
  assert.equal((await detail(application)).appliedAt, '2024-03-09');
});
