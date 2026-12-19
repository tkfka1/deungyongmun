import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { DraftPreview } from '../../shared/preparation.js';
import { renderResumeHtml } from '../../shared/render.js';
import { sampleResume } from '../../shared/sample.js';
import type { CompletionRequest } from '../ai/types.js';
import { careerGraph, saveItem } from '../career/graph.js';
import { Store } from '../db.js';
import { JobsRepo, migrateJobs } from '../jobs/repo.js';
import { preparationModule } from './index.js';

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'dym-prepare-'));
  const store = Store.open(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const { db } = store;
  migrateJobs(db);
  preparationModule.migrate(db);
  store.seedIfEmpty();
  const repo = new JobsRepo(db);
  const job = repo.insert({
    company: '가상 기업',
    title: '가상 운영 직군',
    description: '배포 자동화',
    location: null,
    source: 'manual',
    sourceId: null,
    url: null,
    experience: null,
    fitScore: null,
  });
  assert.equal(job.kind, 'added');
  const id = job.job.id;
  const calls: CompletionRequest[] = [];
  const changes: string[] = [];
  const app = preparationModule.routes({
    store,
    db,
    config: { host: '127.0.0.1', account: null, dataDir: dir },
    publish: (_, e) => changes.push(e.id!),
    ai: {
      async complete(req) {
        calls.push(req);
        const rows = JSON.parse(req.prompt).rows as { id: string; type: string }[];
        return {
          text: JSON.stringify({
            rows: rows.map((r) => ({ id: r.id, text: r.type === '이력서' ? '배포 자동화로 8분으로 단축했습니다.' : '배포 자동화로 8초로 단축했습니다.' })),
          }),
          providerId: 'test',
          model: null,
        };
      },
    },
  });
  const post = (action: string, body: unknown) =>
    app.request(`/${id}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const preview = async (body: unknown): Promise<DraftPreview> => {
    const res = await post('preview', body);
    assert.equal(res.status, 200);
    return res.json();
  };
  function add() {
    careerGraph(`${store.path}.career.lbug`, (c) => {
      const tech = saveItem(c, undefined, { categoryId: 'skills', name: 'Kubernetes', comment: '' });
      saveItem(c, undefined, {
        categoryId: 'projects',
        name: '배포 자동화',
        detail: '배포 시간을 30분에서 8분으로 단축. 출처 검토 파일',
        comment: '개인 연락처',
        links: [{ to: tech, label: '사용 <기술>' }],
      });
    });
  }
  return { repo, id, store, post, preview, calls, changes, add };
}

test('AI는 요청 시에만 호출하고 개인정보와 타 항목의 수치를 제외한다', async (t) => {
  const { store, post, preview, calls, changes, add } = setup(t);
  assert.equal((await post('preview', { kinds: ['resume'] })).status, 422);
  add();
  const kinds = ['resume', 'career', 'portfolio'];
  const local = await preview({ kinds });
  assert.equal(calls.length, 0);
  assert.equal(store.listResumes().length, 1);
  assert.deepEqual(store.documentTypes(), ['이력서']);
  const html = renderResumeHtml(local.documents[2].data, { fontBase: '/fonts/' });
  assert.match(html, /사용 &lt;기술&gt;/);
  assert.doesNotMatch(html, /개인 연락처|검토 파일|<기술>/);
  const ai = await preview({ kinds, providerId: 'test', model: 'example' });
  assert.equal(calls[0].model, 'example');
  assert.equal(calls[0].providerId, 'test');
  assert.doesNotMatch(calls[0].prompt, /개인 연락처|검토 파일/);
  assert.match(JSON.stringify(ai.documents[0]), /배포 자동화로 8분으로/);
  assert.doesNotMatch(JSON.stringify(ai.documents), /8초/);
  assert.deepEqual(changes, []);
});
test('미리보기 토큰은 한 번만 저장하고 대표 이력서와 제출 파일을 유지한다', async (t) => {
  const { store, repo, id, post, preview, changes, add } = setup(t);
  add();
  const primary = store.createResume('가상 대표', sampleResume);
  repo.linkResume(id, primary.id);
  store.saveSubmissionPdf(primary.id, 'sample.pdf', new Uint8Array([1, 2, 3]));
  const { token } = await preview({ kinds: ['resume', 'career'] });
  const result = await post('save', { token });
  assert.equal(result.status, 201);
  assert.equal((await post('save', { token })).status, 409);
  assert.equal(repo.resumeForJob(id), primary.id);
  assert.equal(repo.documentsForJob(id).length, 3);
  assert.deepEqual([...store.getSubmissionPdf(primary.id)!.content], [1, 2, 3]);
  assert.deepEqual(changes, (await result.json()).ids);
});
test('문항 초과, 중복, 바뀐 원문을 저장하지 않는다', async (t) => {
  const { repo, id, post, preview, changes, add } = setup(t);
  add();
  const { token, documents } = await preview({
    kinds: ['resume', 'essay'],
    questions: [
      { question: '경험', limit: 5 },
      { question: '성과', limit: 100 },
    ],
  });
  const item = documents[1].data.sections[0].entries[0].text!.id;
  assert.equal((await post('save', { token })).status, 400);
  const duplicate = await preview({
    kinds: ['essay'],
    questions: [
      { question: '경험', limit: 100 },
      { question: '성과', limit: 100 },
    ],
  });
  assert.match((await (await post('save', { token: duplicate.token })).json()).error, /같은 문장/);
  repo.update(id, { description: '다른 공고 내용' });
  assert.equal((await post('save', { token, edits: { [item]: '자동화' } })).status, 409);
  assert.deepEqual(changes, []);
  assert.equal(repo.documentsForJob(id).length, 0);
});

test('리포트는 기간, 연결된 경력과 작업을 표시하고 기술 목록을 프로젝트 끝에 둔다', async (t) => {
  const { store, preview } = setup(t);
  careerGraph(`${store.path}.career.lbug`, (c) => {
    const to = saveItem(c, undefined, { categoryId: 'experience', name: '가상 기술원', comment: '' });
    saveItem(c, undefined, {
      categoryId: 'projects',
      name: '배포 개선',
      detail: '2022.03 ~ 2023.04 버전 관리 절차 개선. 기술 도구 A; 도구 B. 변경 이력 확인 자동화.',
      comment: '',
      links: [{ to, label: '수행' }],
    });
  });
  const { documents } = await preview({ kinds: ['career'] });
  const { data } = documents[0];
  assert.equal(data.template, 'report');
  const project = data.sections.find((s) => s.kind === 'projects')!.entries[0];
  assert.equal(project.period, '2022.03 ~ 2023.04');
  assert.equal(project.subtitle, '가상 기술원');
  assert.deepEqual(
    project.bullets.map((b) => b.text),
    ['버전 관리 절차 개선.', '변경 이력 확인 자동화.', '기술 도구 A · 도구 B.'],
  );
});
