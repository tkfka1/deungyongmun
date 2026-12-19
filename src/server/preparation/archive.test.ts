import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Store } from '../db.js';
import { JobsRepo, migrateJobs } from '../jobs/repo.js';
import { archiveModule } from './archive.js';
import { pdfFingerprint } from './review.js';

// 네트워크와 브라우저 없이 실제 PDF 파서로 읽을 수 있는 한 쪽짜리 문서.
function pdf(title: string) {
  const stream = `BT /F 12 Tf 20 200 Td (${title}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] /Resources << /Font << /F 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let data = '%PDF-1.4\n';
  let xref = 'xref\n0 6\n0000000000 65535 f \n';
  for (const [index, object] of objects.entries()) {
    xref += `${String(data.length).padStart(10, '0')} 00000 n \n`;
    data += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  return Buffer.from(`${data}${xref}trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n${data.length}\n%%EOF\n`);
}

const editor = pdf('Editor version');
const edited = pdfFingerprint({ origin: 'editor', content: editor, text: ['Editor version'] });
const original = pdf('Submitted version');
const submitted = pdfFingerprint({ origin: 'submission', content: original, text: ['Submitted version'] });

function setup(t: TestContext) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { db } = store;
  migrateJobs(db);
  archiveModule.migrate(db);
  const jobs = new JobsRepo(db);
  function createJob(title: string) {
    const result = jobs.insert({
      company: '가상 기업',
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
  const first = createJob('플랫폼');
  const second = createJob('데이터');
  const record = store.createResume('예시 이력서', { version: 1, basics: { name: 'Sample', links: [] }, sections: [] });
  jobs.attachDocument(first, record.id);
  const renderer = { render: async () => editor };
  const app = archiveModule.routes({
    store,
    db,
    config: { host: '127.0.0.1', account: null, dataDir: ':memory:' },
    ai: { complete: async () => assert.fail('보관 중 AI 호출') },
    pdf: renderer,
  });
  const post = (fingerprint?: string, job = first) =>
    app.request(`/${job}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resumeId: record.id, fingerprint }),
    });
  const list = async (job = first) => {
    const response = await app.request(`/${job}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  const get = (id: string, kind: 'text' | 'pdf', job = first) => app.request(`/${job}/${id}/${kind}`);
  const remove = (id: string, job = first) => app.request(`/${job}/${id}`, { method: 'DELETE' });
  return { store, jobs, record, first, second, renderer, post, list, get, remove };
}

test('검사한 제출 PDF의 원본과 쪽별 본문을 보관하고 이후 교체해도 각 버전을 유지한다', async (t) => {
  const { store, record, post, list, get } = setup(t);
  store.saveSubmissionPdf(record.id, 'example.pdf', original);
  const response = await post(submitted);
  assert.equal(response.status, 201);
  const { id } = await response.json();
  assert.ok(id);
  const entries = await list();
  assert.equal(entries.length, 1);
  const { createdAt, ...summary } = entries[0];
  assert.ok(Number.isFinite(Date.parse(createdAt)));
  assert.deepEqual(summary, { id, resumeId: record.id, title: record.title, origin: 'submission', pages: 1 });
  const replacement = pdf('Newer submission');
  store.saveSubmissionPdf(record.id, 'example.pdf', replacement);
  assert.equal((await post(submitted)).status, 409);
  assert.equal((await list()).length, 1);
  const saved = await post(pdfFingerprint({ origin: 'submission', content: replacement, text: ['Newer submission'] }));
  assert.equal(saved.status, 201);
  const next = await saved.json();
  assert.notEqual(next.id, id);
  assert.equal((await list()).length, 2);
  assert.deepEqual(await (await get(next.id, 'text')).json(), ['Newer submission']);
  assert.deepEqual(await (await get(id, 'text')).json(), ['Submitted version']);
  const download = await get(id, 'pdf');
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'application/pdf');
  assert.equal(download.headers.get('content-disposition'), `attachment; filename="archive-${id}.pdf"`);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), original);
});

test('편집본 중복 보관을 한 건으로 제한하고 공고별 조회와 삭제를 분리한다', async (t) => {
  const { store, jobs, record, first, second, post, list, get, remove } = setup(t);
  assert.equal((await post(edited, second)).status, 404);
  const responses = await Promise.all([post(edited), post(edited)]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 409]);
  const entries = await list();
  assert.equal(entries.length, 1);
  const [item] = entries;
  assert.equal(item.origin, 'editor');
  assert.deepEqual(await list(second), []);
  assert.equal((await get(item.id, 'text', second)).status, 404);
  assert.equal((await get(item.id, 'pdf', second)).status, 404);
  assert.equal((await remove(item.id, second)).status, 204);
  assert.deepEqual(await (await get(item.id, 'text')).json(), ['Editor version']);
  jobs.linkResume(second, record.id);
  assert.equal((await post(edited, second)).status, 201);
  assert.equal((await remove(item.id)).status, 204);
  assert.deepEqual(await list(), []);
  assert.equal((await get(item.id, 'text')).status, 404);
  assert.equal((await get(item.id, 'pdf')).status, 404);
  assert.equal((await list(second)).length, 1);
  assert.ok(jobs.delete(second));
  assert.deepEqual(await list(second), []);
  assert.ok(store.getResume(record.id));
  assert.ok(jobs.jobTargetForDocument(record.id, first));
});

test('누락 또는 불일치한 검사값과 손상된 제출 PDF를 거절하고 기록을 남기지 않는다', async (t) => {
  const { store, record, post, list } = setup(t);
  assert.equal((await post()).status, 400);
  assert.equal((await post('')).status, 400);
  assert.equal((await post('0'.repeat(64))).status, 409);
  store.saveSubmissionPdf(record.id, 'example.pdf', original);
  assert.equal((await post(edited)).status, 409);
  store.saveSubmissionPdf(record.id, 'broken.pdf', Buffer.from('%PDF-1.4\n%%EOF'));
  assert.equal((await post(submitted)).status, 422);
  assert.deepEqual(await list(), []);
});

test('PDF 생성 도중 편집본이나 제출용 파일, 공고 연결이 바뀌면 보관을 거절한다', async (t) => {
  const { store, renderer, jobs, record, first, post, list } = setup(t);
  renderer.render = async () => {
    store.db.prepare("UPDATE resumes SET updated_at='2000-01-01' WHERE id=?").run(record.id);
    return editor;
  };
  assert.equal((await post(edited)).status, 409);
  renderer.render = async () => {
    store.saveSubmissionPdf(record.id, 'example.pdf', original);
    return editor;
  };
  assert.equal((await post(edited)).status, 409);
  store.deleteSubmissionPdf(record.id);
  renderer.render = async () => {
    jobs.detachDocument(first, record.id);
    return editor;
  };
  assert.equal((await post(edited)).status, 409);
  assert.deepEqual(await list(), []);
});

test('제출용 파일을 읽은 직후 같은 이름의 새 PDF로 바꾸면 이전 PDF를 보관하지 않는다', async (t) => {
  const { store, record, post, list } = setup(t);
  store.saveSubmissionPdf(record.id, 'example.pdf', original);
  const read = store.getSubmissionPdf.bind(store);
  t.mock.method(
    store,
    'getSubmissionPdf',
    (id: string) => {
      const file = read(id);
      store.saveSubmissionPdf(id, 'example.pdf', pdf('Replacement'));
      return file;
    },
    { times: 1 },
  );
  assert.equal((await post(submitted)).status, 409);
  assert.deepEqual(await list(), []);
});
