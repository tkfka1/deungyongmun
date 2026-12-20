import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { Hono } from 'hono';
import type { AppContext } from '../context.js';
import { Store } from '../db.js';
import { JobsRepo, migrateJobs } from '../jobs/repo.js';
import type { DraftBundle } from './drafts.js';
import { registerPreviewPdf } from './previewPdf.js';

// 빌드 서버에서 브라우저 없이도 텍스트 추출과 머리글 인코딩을 확인한다.
function samplePdf(pages = 1, text = 'Sample Company') {
  const stream = `BT /F 12 Tf 20 200 Td (${text}) Tj ET`;
  const children = Array.from({ length: pages }, (_, index) => `${index + 5} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${children}] /Count ${pages} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ...Array(pages).fill('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] /Resources << /Font << /F 3 0 R >> >> /Contents 4 0 R >>'),
  ];
  let data = '%PDF-1.4\n';
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const [index, object] of objects.entries()) {
    xref += `${String(data.length).padStart(10, '0')} 00000 n \n`;
    data += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  return Buffer.from(`${data}${xref}trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${data.length}\n%%EOF\n`);
}

function setup(t: TestContext) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  migrateJobs(store.db);
  const jobs = new JobsRepo(store.db);
  const result = jobs.insert({
    company: '가상 기업',
    title: '개발자',
    source: 'manual',
    sourceId: null,
    url: null,
    experience: null,
    description: '시험용',
    location: null,
    fitScore: null,
  });
  assert.equal(result.kind, 'added');
  const jobId = result.job.id;
  const first = randomUUID(),
    second = randomUUID(),
    token = randomUUID();
  const bundles: DraftBundle[] = [
    {
      doc: {
        kind: 'resume',
        title: '비공개 문서명',
        documentType: '이력서',
        sources: { item: { name: '자료', detail: '숨겨진 출처' } },
        data: {
          version: 1,
          template: 'report',
          basics: { name: 'Sample', links: [] },
          sections: [{ kind: 'experience', id: 's', title: '경력', entries: [{ id: 'item', title: 'Company', bullets: [{ id: first, text: '초기 문장' }] }] }],
        },
      },
      refs: [{ id: 'source', hash: '일련번호', name: '개인 메모' }],
      questions: [],
    },
    {
      doc: {
        kind: 'essay',
        title: '질문',
        documentType: '자기소개서',
        sources: { answer: { name: '자료', detail: '원문', limit: 10 } },
        data: {
          version: 1,
          basics: { name: 'Sample', links: [] },
          sections: [
            { kind: 'custom', id: 's2', title: '자기소개서', entries: [{ id: 'answer', title: '기여', text: { id: second, text: '다른 문서' }, bullets: [] }] },
          ],
        },
      },
      refs: [],
      questions: [{ question: '기여', limit: 10 }],
    },
  ];
  const pending = new Map([[token, { jobId, signature: '비공개 서명', edits: {} as Record<string, string>, bundles }]]);
  const calls: string[] = [];
  const ctx: AppContext = {
    store,
    db: store.db,
    config: { host: '127.0.0.1', account: null, dataDir: ':memory:' },
    ai: { complete: async () => assert.fail('AI 요청 금지') },
    pdf: {
      render: async (html) => {
        calls.push(html);
        return samplePdf();
      },
    },
  };
  const app = new Hono();
  registerPreviewPdf(app, ctx, pending);
  const post = (body: unknown, id = jobId, key = token) =>
    app.request(`/${id}/preview/${key}/pdf`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { ctx, post, pending, jobs, calls, first, second, token, jobId };
}

test('미리보기에는 선택한 문서의 수정 문장만 담고 초안과 저장소는 유지한다', async (t) => {
  const { ctx, post, pending, calls, first, second } = setup(t);
  const initial = structuredClone(pending);
  const edits = { [first]: '  수정 (기여) <script> https://example.org sample@example.com  ', [second]: '다른 수정 문장' };
  const response = await post({ kind: 'resume', edits, compact: true });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'application/pdf');
  assert.match(response.headers.get('Content-Disposition')!, /^inline;/);
  assert.match(response.headers.get('Cache-Control')!, /no-store/);
  assert.equal(response.headers.get('X-Pdf-Pages'), '1');
  const warnings = JSON.parse(decodeURIComponent(response.headers.get('X-Pdf-Warnings')!));
  assert.match(warnings[0], /이메일이나 전화번호/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), samplePdf());
  assert.match(calls[0], /data-template="compact"/);
  assert.ok(calls[0].includes('>수정 (기여) &lt;script&gt; https://example.org sample@example.com<'));
  assert.doesNotMatch(calls[0], /초기 문장|다른 문서|다른 수정 문장|비공개|숨겨진 출처|개인 메모|일련번호/);
  assert.equal((await post({ kind: 'resume', edits: {} })).status, 200);
  assert.match(calls[1], /data-template="report"/);
  assert.match(calls[1], /초기 문장/);
  const essay = await post({ kind: 'essay', edits });
  assert.equal(essay.status, 200);
  assert.deepEqual(
    JSON.parse(decodeURIComponent(essay.headers.get('X-Pdf-Warnings')!)).filter((m: string) => m.includes('이메일')),
    [],
  );
  assert.match(calls[2], /다른 수정 문장/);
  assert.doesNotMatch(calls[2], /수정 \(기여\)/);
  assert.deepEqual(pending, initial);
  assert.deepEqual(ctx.store.listResumes(), []);
});

test('잘못된 종류, 알 수 없는 문장, 빈 문장과 설정 범위를 넘은 내용은 렌더링 전에 거절한다', async (t) => {
  const { post, first, second, calls } = setup(t);
  for (const input of [
    { kind: 'unknown' },
    { kind: 'career' },
    { kind: 'resume', compact: 'yes' },
    { kind: 'resume', data: {} },
    { kind: 'resume', edits: { [randomUUID()]: '없는 문장' } },
    { kind: 'resume', edits: { [first]: '  ' } },
    { kind: 'resume', edits: { [first]: 'x'.repeat(10001) } },
    { kind: 'essay', edits: { [second]: 'x'.repeat(11) } },
  ])
    assert.equal((await post(input)).status, 400);
  assert.equal(calls.length, 0);
});

test('공고와 토큰을 대조하며 삭제된 공고와 렌더링 중 만료된 초안을 반환하지 않는다', async (t) => {
  const { post, ctx, pending, token, jobId, calls } = setup(t);
  assert.equal((await post({ kind: 'resume' }, 'other')).status, 409);
  assert.equal((await post({ kind: 'resume' }, jobId, randomUUID())).status, 409);
  assert.equal(calls.length, 0);
  ctx.pdf = {
    render: async () => {
      pending.delete(token);
      return samplePdf();
    },
  };
  assert.equal((await post({ kind: 'resume' })).status, 409);
  const another = setup(t);
  another.jobs.delete(another.jobId);
  assert.equal((await another.post({ kind: 'resume' })).status, 409);
});

test('출력 미지원, 손상된 파일, 크기 초과를 구분하고 내부 오류는 노출하지 않는다', async (t) => {
  const { post, ctx } = setup(t);
  ctx.pdf = undefined;
  assert.equal((await post({ kind: 'resume' })).status, 503);
  ctx.pdf = { render: async () => Buffer.from('broken') };
  assert.equal((await post({ kind: 'resume' })).status, 422);
  ctx.pdf = { render: async () => Buffer.alloc(10 * 1024 * 1024 + 1) };
  assert.equal((await post({ kind: 'resume' })).status, 413);
  ctx.pdf = {
    render: async () => {
      throw new Error('내부 정보');
    },
  };
  const failed = await post({ kind: 'resume' });
  assert.equal(failed.status, 422);
  assert.doesNotMatch(await failed.text(), /내부 정보/);
});

test('수정 내용을 생략하면 복원된 초안을 사용하고 새 입력이 있으면 그 내용을 우선한다', async (t) => {
  const { pending, first, calls, post, token } = setup(t);
  const state = pending.get(token)!;
  state.edits = { [first]: '  복원된 내용  ' };
  assert.equal((await post({ kind: 'resume' })).status, 200);
  assert.match(calls[0], />복원된 내용</);
  assert.equal((await post({ kind: 'resume', edits: { [first]: '새로운 내용' } })).status, 200);
  assert.match(calls[1], />새로운 내용</);
  assert.equal(state.edits[first], '  복원된 내용  ');
});

test('긴 한글 경고는 인코딩 후에도 8KiB 이내로 유지하고 생략한 건수를 정확히 표시한다', async (t) => {
  const { post, ctx } = setup(t);
  const pageCount = 100;
  const pdf = samplePdf(pageCount, '');
  ctx.pdf = { render: async () => pdf };
  const response = await post({ kind: 'resume' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Pdf-Pages'), String(pageCount));
  const encoded = response.headers.get('X-Pdf-Warnings')!;
  assert.ok(Buffer.byteLength(`X-Pdf-Warnings: ${encoded}\r\n`) <= 8 * 1024);
  const warnings: string[] = JSON.parse(decodeURIComponent(encoded));
  const summary = warnings.pop();
  assert.ok(warnings.length > 0 && warnings.length < pageCount);
  for (const [index, warning] of warnings.entries()) {
    assert.ok(warning.startsWith(`${index + 1}쪽`));
    assert.ok(warning.endsWith('확인하세요.'));
  }
  assert.equal(summary, `이 밖에 경고 ${pageCount - warnings.length}건이 있습니다.`);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), pdf);
});
