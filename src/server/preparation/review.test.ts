import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ResumeRecord } from '../../shared/resume.js';
import type { AppContext } from '../context.js';
import { Store } from '../db.js';
import { JobsRepo, migrateJobs } from '../jobs/repo.js';
import { pdfFingerprint, pdfWarnings, readPdf, reviewModule } from './review.js';

// ASCII만 담은 실제 PDF를 메모리에서 만든다. Chromium을 설치하지 않는 단위 테스트 환경에서도 같은 파서를 거친다.
function pdf(...pages: string[]) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (const page of pages) {
    const stream = `BT /F1 12 Tf 20 800 Td (${page}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    );
  }
  let content = '%PDF-1.4\n';
  let table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const [index, object] of objects.entries()) {
    table += `${String(content.length).padStart(10, '0')} 00000 n \n`;
    content += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  return Buffer.from(`${content}${table}trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${content.length}\n%%EOF\n`);
}

const example: ResumeRecord = {
  id: 'sample',
  title: '예시',
  updatedAt: '',
  documentType: '이력서',
  data: {
    version: 1,
    basics: { name: 'Sample', email: 'sample@example.com', links: [] },
    sections: [{ id: 's', title: '자격증', kind: 'certifications', entries: [{ id: 'e', title: 'ABC', period: '2024.03', bullets: [] }] }],
  },
};
const valid = 'Sample sample@example.com ABC 2024-03-01';

function setup(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'dym-review-'));
  const store = Store.open(dataDir);
  t.after(() => {
    store.close();
    rmSync(dataDir, { force: true, recursive: true });
  });
  migrateJobs(store.db);
  const jobs = new JobsRepo(store.db);
  const job = jobs.insert({
    company: '가상기업',
    title: '개발자',
    source: 'manual',
    sourceId: null,
    url: null,
    experience: null,
    description: '개발',
    location: null,
    fitScore: null,
  });
  assert.equal(job.kind, 'added');
  const record = store.createResume(example.title, example.data);
  jobs.linkResume(job.job.id, record.id);
  const path = `/${job.job.id}/${record.id}`;
  const calls: string[] = [];
  const ctx: AppContext = {
    config: { host: '127.0.0.1', account: null, dataDir },
    store,
    db: store.db,
    ai: {
      complete: async () => {
        throw new Error('AI를 호출하면 안 됩니다.');
      },
    },
    pdf: {
      render: async (html) => {
        calls.push(html);
        return html.includes('data-template="compact"') ? pdf(valid) : pdf(valid, 'More work');
      },
    },
  };
  const app = reviewModule.routes(ctx);
  return { ctx, store, record, calls, get: (suffix = '') => app.request(path + suffix), app };
}

test('편집본은 페이지별로 추출하고 목표 분량 초과 시에만 컴팩트 출력을 비교한다', async (t) => {
  const { get, store, record, calls, app } = setup(t);
  assert.equal((await app.request(`/other/${record.id}`)).status, 404);
  assert.equal((await app.request(`/other/${record.id}/compact`)).status, 404);
  for (const bad of ['0', '-1', '1.2', '51', 'abc', '']) assert.equal((await get(`?target=${bad}`)).status, 400);
  assert.equal(calls.length, 0);
  const regular = await get('?target=2');
  assert.equal(regular.status, 200);
  assert.match(regular.headers.get('cache-control')!, /no-store/);
  const body = await regular.json();
  assert.equal(body.origin, 'editor');
  assert.equal(body.contentReview.source, 'editor');
  assert.equal(body.pages, 2);
  assert.deepEqual(body.text, [valid, 'More work']);
  assert.deepEqual(body.warnings, []);
  assert.equal(body.compactPages, null);
  assert.equal(
    body.fingerprint,
    createHash('sha256')
      .update(JSON.stringify(['editor', body.text]))
      .digest('hex'),
  );
  assert.equal(calls.length, 1);
  const shortened = await (await get('?target=1')).json();
  assert.equal(shortened.compactPages, 1);
  assert.equal(shortened.fingerprint, body.fingerprint);
  assert.equal(calls.length, 3);
  const compact = await get('/compact');
  assert.equal(compact.headers.get('content-type'), 'application/pdf');
  assert.deepEqual(Buffer.from(await compact.arrayBuffer()), pdf(valid));
  assert.deepEqual(store.getResume(record.id), record);
});

test('저장한 제출 PDF를 우선하며 파서가 원본을 변경하지 않는다', async (t) => {
  const { get, store, record, calls, ctx } = setup(t);
  const bytes = pdf('Other', 'Unrelated');
  store.saveSubmissionPdf(record.id, 'file.pdf', bytes);
  const body = await (await get('?target=1')).json();
  assert.equal(body.origin, 'submission');
  assert.equal(body.contentReview.source, 'submission');
  assert.deepEqual(body.contentReview.findings, []);
  assert.deepEqual(body.text, ['Other', 'Unrelated']);
  assert.equal(body.compactPages, null);
  assert.equal(body.fingerprint, createHash('sha256').update(bytes).digest('hex'));
  assert.match(body.warnings.join(' '), /이메일/);
  const parsed = await readPdf(ctx, record);
  assert.deepEqual(Buffer.from(parsed.content), bytes);
  assert.equal(pdfFingerprint(parsed), body.fingerprint);
  assert.equal((await get('/compact')).status, 409);
  assert.equal(calls.length, 0);
});

test('읽을 수 없는 파일은 편집본으로 바꾸지 않고 과도한 분량은 검사하지 않는다', async (t) => {
  const { get, store, record, calls } = setup(t);
  store.saveSubmissionPdf(record.id, 'file.pdf', Buffer.from('%PDF-1.4\n%%EOF'));
  assert.equal((await get()).status, 422);
  store.saveSubmissionPdf(record.id, 'file.pdf', pdf(...Array(101).fill('Page')));
  assert.equal((await get()).status, 413);
  assert.equal(calls.length, 0);
});

test('빈 쪽, 글자 깨짐, 자격증 날짜와 연락처 불일치를 구분한다', () => {
  const issues = pdfWarnings(example, ['', 'Sample ??? ABC 2024년 4월']);
  assert.match(issues.join(' '), /1쪽.*빈 페이지/);
  assert.match(issues.join(' '), /2쪽.*깨진/);
  assert.match(issues.join(' '), /이메일/);
  assert.match(issues.join(' '), /자격증 날짜/);
  assert.deepEqual(pdfWarnings(example, ['Sample sample@example.com ABC 2024년 3월']), []);
});

test('부속 문서에 생략한 연락처와 실제로 잘못 기재한 연락처를 구분한다', () => {
  for (const documentType of ['지원용 경력기술서', '포트폴리오', '자기소개서', 'Cover Letter']) {
    const doc = { ...example, documentType };
    assert.deepEqual(pdfWarnings(doc, ['Sample ABC 2024-03-01']), []);
    assert.match(pdfWarnings(doc, ['Sample other@example.com ABC 2024-03-01']).join(' '), /이메일/);
    assert.match(pdfWarnings(doc, ['Sample ABC 2023-10-01']).join(' '), /자격증/);
  }
  assert.match(pdfWarnings({ ...example, documentType: '지원용 이력서' }, ['Sample ABC 2024-03-01']).join(' '), /이메일/);
});
