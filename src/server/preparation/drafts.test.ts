import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { DraftPreview } from '../../shared/preparation.js';
import { renderResumeHtml } from '../../shared/render.js';
import { sampleResume } from '../../shared/sample.js';
import type { CompletionRequest } from '../ai/types.js';
import { WRITING_GUIDE } from '../ai/writing.js';
import { careerGraph, saveItem } from '../career/graph.js';
import { Store } from '../db.js';
import { JobsRepo, migrateJobs } from '../jobs/repo.js';
import { preparationModule } from './index.js';

interface Row {
  id: string;
  type: string;
  title: string;
  editTitle: boolean;
  source: string;
}

function setup(t: TestContext, reply?: (row: Row) => { title?: string; text: string }) {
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
  const ai = {
    async complete(req: CompletionRequest) {
      calls.push(req);
      const rows = JSON.parse(req.prompt).rows as Row[];
      return {
        text: JSON.stringify({
          rows: rows.map((r) => ({
            id: r.id,
            ...(reply?.(r) ?? { text: r.type === '이력서' ? '배포 자동화로 8분으로 단축했습니다.' : '배포 자동화로 8초로 단축했습니다.' }),
          })),
        }),
        providerId: 'test',
        model: null,
      };
    },
  };
  const app = preparationModule.routes({
    store,
    db,
    config: { host: '127.0.0.1', account: null, dataDir: dir },
    publish: (_, e) => changes.push(e.id!),
    ai,
  });
  const post = (action: string, body: unknown, signal?: AbortSignal) =>
    app.request(`/${id}/${action}`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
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
  return { repo, id, store, post, preview, calls, changes, add, ai };
}

test('AI는 요청 시에만 호출하고 개인정보와 타 항목의 수치를 제외한다', async (t) => {
  const { store, post, preview, calls, changes, add, repo, id } = setup(t);
  repo.update(id, { description: '배포 자동화\n지원 검토 메모\n\n면접 예상 질문과 희망 연봉' });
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
  assert.doesNotMatch(calls[0].prompt, /개인 연락처|검토 파일|면접 예상 질문|희망 연봉/);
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

test('공고의 필수 요건, 담당 업무, 우대를 구분하고 같은 직장의 무관한 프로젝트는 제외한다', async (t) => {
  const { store, repo, id, preview, post, calls } = setup(t);
  repo.update(id, { description: '필수 요건: Kubernetes 운영\n담당 업무: 문서 변환\n우대 사항: Python\n복지\n사내 게임 대회' });
  careerGraph(`${store.path}.career.lbug`, (c) => {
    const role = saveItem(c, undefined, { categoryId: 'experience', name: '가상 연구소', comment: '', detail: '문서 변환 담당' });
    const links = [{ to: role, label: '수행' }];
    const unrelated = saveItem(c, undefined, { categoryId: 'projects', name: '게임 대회', detail: '행사 운영', comment: 'Kubernetes', links });
    saveItem(c, undefined, { categoryId: 'projects', name: '점검 도구', detail: 'Python으로 파일 확인', comment: '', links });
    saveItem(c, undefined, { categoryId: 'projects', name: '변환 모듈', detail: '문서 변환 과정을 자동화했습니다.', comment: '', links });
    saveItem(c, undefined, {
      categoryId: 'projects',
      name: '서버 이전',
      detail: 'k8s 환경으로 이전했습니다.',
      comment: '',
      links: [...links, { to: unrelated, label: '후속' }],
    });
  });
  const result = await preview({ kinds: ['resume', 'career', 'portfolio', 'essay'], questions: [{ question: 'Python을 사용한 사례', limit: 100 }] });
  assert.equal(result.documents.length, 4);
  assert.doesNotMatch(JSON.stringify(result.documents), /게임 대회|행사 운영/);
  for (const doc of result.documents.slice(0, 3)) {
    const projects = doc.data.sections.find((s) => s.kind === 'projects')!;
    assert.deepEqual(
      projects.entries.map((entry) => entry.title),
      ['서버 이전', '변환 모듈', '점검 도구'],
    );
  }
  assert.match(result.documents[3].data.sections[0].entries[0].text!.text, /Python/);
  repo.update(id, { description: '필수 요건: 간호사 면허' });
  assert.equal((await post('preview', { kinds: ['portfolio'], providerId: 'test' })).status, 422);
  assert.equal(calls.length, 0);
});

test('경력기술서는 전체 작업을, 이력서는 뒤에 나온 핵심 조치와 성과를 담고 면담 표지는 제출하지 않는다', async (t) => {
  const { store, preview } = setup(t);
  const detail = [
    '기간 · 2022.03 ~ 2022.05',
    '정기 회의에 참여했습니다.',
    '자료를 정리했습니다.',
    '점검 목록을 검토했습니다.',
    '담당 역할 · 배포 도구 개발',
    '수행 내용 · 배포 전 검사를 자동화했습니다.',
    '성과 · 검사 시간을 7분에서 3분으로 줄였습니다.',
    '비교 기준 · 변경 전후 한 달 평균',
    '사용 기술 · 도구 가; 도구 나',
    '배운 점 · 다음에는 점검 항목을 먼저 합의하겠습니다.',
    '근거 자료 · 합성 검증 문서',
  ].join('\n');
  careerGraph(`${store.path}.career.lbug`, (c) => {
    saveItem(c, undefined, { categoryId: 'projects', name: '배포 자동화', comment: '', detail });
  });
  const { documents } = await preview({ kinds: ['resume', 'career', 'essay', 'portfolio'] });
  const [brief, report, essay, portfolio] = documents.map(({ data }) => data.sections[0].entries[0]);
  for (const entry of [brief, report, portfolio]) {
    assert.equal(entry.period, '2022.03 ~ 2022.05');
    assert.doesNotMatch(entry.bullets.map((b) => b.text).join(' '), /다음에는|2022/);
    assert.match(entry.bullets.map((b) => b.text).join(' '), /7분에서 3분/);
    assert.match(entry.bullets.map((b) => b.text).join(' '), /변경 전후 한 달 평균/);
  }
  assert.match(JSON.stringify(brief.bullets), /배포 전 검사/);
  assert.doesNotMatch(JSON.stringify(brief.bullets), /정기 회의|자료를 정리/);
  assert.match(JSON.stringify(report.bullets), /정기 회의/);
  assert.equal(report.bullets.at(-1)!.text, '도구 가 · 도구 나');
  assert.match(essay.text!.text, /다음에는/);
  assert.doesNotMatch(essay.text!.text, /2022|도구 가/);
  assert.doesNotMatch(JSON.stringify(documents), /담당 역할|수행 내용|성과 ·|비교 기준|사용 기술|배운 점|합성 검증 문서/);
});

test('AI는 제출용 제목을 같은 프로젝트 근거로만 고치고 재직처와 자기소개서 문항을 보존한다', async (t) => {
  const { store, preview, calls, repo, id } = setup(t, (row) => ({
    title: row.title === '초기 작업' ? '배포 검사 자동화' : row.title === '보조 작업' ? '배포 비용 절감' : '배포 80% 단축',
    text: '배포 검사를 자동화했습니다.',
  }));
  repo.update(id, { description: '필수: 배포 자동화\n복지\n도서 지원' });
  careerGraph(`${store.path}.career.lbug`, (c) => {
    for (const name of ['초기 작업', '나머지 작업', '보조 작업', '가상 연구소']) {
      saveItem(c, undefined, {
        categoryId: name === '가상 연구소' ? 'experience' : 'projects',
        name,
        detail: '배포 검사 자동화\n개인 메모: 검토 중',
        comment: '별도 보관',
      });
    }
  });
  const question = '실제로 맡은 역할은 무엇입니까?';
  const { documents, warnings } = await preview({ kinds: ['resume', 'essay'], questions: [{ question, limit: 100 }], providerId: 'test' });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].system?.includes(WRITING_GUIDE));
  assert.doesNotMatch(calls[0].prompt, /검토 중|별도 보관|도서 지원/);
  const rows = JSON.parse(calls[0].prompt).rows as Row[];
  assert.equal(rows.filter((r) => r.editTitle).length, 3);
  assert.equal(documents[0].data.sections[0].entries[0].title, '가상 연구소');
  const projects = documents[0].data.sections[1].entries;
  assert.deepEqual(new Set(projects.map((p) => p.title)), new Set(['배포 검사 자동화', '나머지 작업', '보조 작업']));
  assert.equal(documents[1].data.sections[0].entries[0].title, question);
  assert.equal(documents[1].data.sections[0].entries[0].text!.text, '배포 검사를 자동화했습니다.');
  assert.match(warnings.join(' '), /제목 2건/);
});

test('긴 기록 끝의 성과를 한 번의 요청에 담고 문항 한도를 넘긴 답변만 보류한다', async (t) => {
  const { store, preview, calls } = setup(t, () => ({ text: '배포 시간을 6분으로 줄였습니다.' }));
  careerGraph(`${store.path}.career.lbug`, (c) => {
    saveItem(c, undefined, {
      categoryId: 'projects',
      name: '배포 자동화',
      comment: '',
      detail: `수행 내용 · 배포 순서를 확인했습니다.\n${'검토할 절차 '.repeat(350)}\n성과 · 배포 시간이 6분으로 줄었습니다.`,
    });
  });
  const { documents, warnings } = await preview({ kinds: ['resume', 'essay'], questions: [{ question: '작업 결과', limit: 8 }], providerId: 'test' });
  assert.equal(calls.length, 1);
  for (const row of JSON.parse(calls[0].prompt).rows as Row[]) {
    assert.ok(row.source.length <= 2200);
    assert.match(row.source, /6분으로 줄었습니다/);
    assert.doesNotMatch(row.source, /검토할 절차/);
  }
  assert.equal(Object.values(documents[0].sources)[0].rewritten, true);
  assert.equal(Object.values(documents[1].sources)[0].rewritten, undefined);
  assert.match(warnings.join(' '), /글자 수/);
});

function longHistory(store: Store) {
  careerGraph(`${store.path}.career.lbug`, (c) => {
    for (let index = 1; index <= 28; index++) {
      saveItem(c, undefined, {
        categoryId: 'projects',
        name: `배포 점검 ${index}`,
        detail: `배포 검사 자동화\n${'검사 항목을 기록했습니다 '.repeat(125)}\n배포 시간을 6분으로 단축했습니다.\n출처: 별도 원본`,
        comment: '개인 기록',
      });
    }
  });
}

test('긴 서류 네 종류는 문서와 프로젝트 경계에서 나누고 같은 요청의 근거만 반영한다', async (t) => {
  const { store, preview, ai } = setup(t);
  longHistory(store);
  const calls: CompletionRequest[] = [];
  const batches: Row[][] = [];
  t.mock.method(ai, 'complete', async (req: CompletionRequest) => {
    calls.push(req);
    const batch: Row[] = JSON.parse(req.prompt).rows;
    batches.push(batch);
    const result = batch.map(({ id }) => ({ id, text: '배포 검사를 자동화했습니다.' }));
    if (calls.length === 1) result.push(result[0]);
    if (calls.length === 2) throw new Error('전송 실패 상세');
    if (calls.length === 3) result.push({ id: batches[1][0].id, text: '배포 검사 기록' });
    if (calls.length === 4) return { text: '응답 형식 오류', providerId: 'test', model: 'example' };
    if (batch[0].type === '포트폴리오') result[0].text = '배포 시간을 6초로 단축했습니다.';
    return { text: JSON.stringify({ rows: result }), providerId: 'test', model: 'example' };
  });
  const { documents, warnings } = await preview({ kinds: ['resume', 'career', 'portfolio', 'essay'], providerId: 'test', model: 'example' });
  assert.equal(documents.length, 4);
  assert.ok(calls.length > 4 && calls.length <= 12);
  assert.ok(calls.reduce((n, req) => n + req.prompt.length, 0) > 60000);
  assert.ok(batches.every((batch) => new Set(batch.map((r) => r.type)).size === 1));
  for (const req of calls) {
    assert.equal(req.providerId, 'test');
    assert.equal(req.model, 'example');
    assert.ok(req.system?.includes(WRITING_GUIDE));
    assert.ok(req.prompt.length <= 60000 && Buffer.byteLength(req.prompt) <= 100000);
    assert.ok(req.timeoutMs && req.timeoutMs > 0 && req.timeoutMs <= 300000);
    assert.doesNotMatch(req.prompt, /개인 기록|별도 원본/);
  }
  const sources = new Map(documents.flatMap((doc) => Object.entries(doc.sources)));
  const sent = batches.flat();
  assert.equal(sent.length, sources.size);
  assert.deepEqual(new Set(sent.map(({ id }) => id)), new Set(sources.keys()));
  for (const row of sent) {
    assert.match(row.source, /배포 시간을 6분/);
    assert.ok(row.source.includes(row.type === '자기소개서' ? '배포 점검' : row.title));
  }
  const rejected = [batches[0][0], ...batches[1], ...batches[3], sent.find((row) => row.type === '포트폴리오')!];
  for (const row of sent) assert.equal(!!sources.get(row.id)?.rewritten, !rejected.includes(row), row.title);
  assert.match(warnings.join(' '), new RegExp(`${rejected.length}건은 기존 초안`));
  assert.doesNotMatch(JSON.stringify({ documents, warnings }), /전송 실패 상세|응답 형식 오류|6초로/);
});

test('초안 요청을 취소하면 뒤의 프로젝트는 보내지 않는다', async (t) => {
  const { store, post, ai } = setup(t);
  longHistory(store);
  const controller = new AbortController();
  const mock = t.mock.method(ai, 'complete', async () => {
    controller.abort();
    return { text: '{"rows":[]}', providerId: 'test', model: null };
  });
  await post('preview', { kinds: ['resume', 'career', 'portfolio', 'essay'], providerId: 'test' }, controller.signal);
  assert.equal(mock.mock.callCount(), 1);
});

test('공고에 명시한 자격을 먼저 고르고 기록된 만료일이 지난 자격은 초안에서만 제외한다', async (t) => {
  const { store, preview, repo, id, add } = setup(t);
  add();
  repo.update(id, { description: '필수 요건\n배포 자동화\n가상기술사 보유' });
  careerGraph(`${store.path}.career.lbug`, (c) => {
    const cert = (name: string, start: string, end = '') =>
      saveItem(c, undefined, {
        categoryId: 'certifications',
        name,
        detail: '',
        comment: '',
        period: { start, end, ongoing: false },
      });
    cert('가상기술사', '2004');
    cert('미래 시험', '2999-01');
    saveItem(c, undefined, { categoryId: 'certifications', name: '예정 자격', detail: '취득 준비 중', comment: '' });
    cert('가상기술사 실습', '2021-01', '2022-02');
    for (let n = 0; n < 7; n++) cert(`다른 자격 ${n}`, '2021-03');
    saveItem(c, undefined, { categoryId: 'certifications', name: '과거 자격', detail: '2020.04 취득. 만료일 2021.04.', comment: '' });
  });
  const result = await preview({ kinds: ['resume'] });
  const entries = result.documents[0].data.sections.find((section) => section.kind === 'certifications')!.entries;
  assert.equal(entries[0].title, '가상기술사');
  assert.equal(entries.length, 6);
  assert.doesNotMatch(JSON.stringify(result.documents), /가상기술사 실습|과거 자격|예정 자격|미래 시험/);
  assert.match(result.warnings.join(' '), /취득하지 않은 자격 2건/);
  assert.match(result.warnings.join(' '), /만료일이 지난 자격 2건/);
  assert.doesNotMatch((await preview({ kinds: ['career'] })).warnings.join(' '), /만료일/);
});

test('공고 자동 생성은 관련 기록이 있을 때만 미리보기 한 건을 만들고 다른 탭의 저장과 중복되지 않는다', async (t) => {
  const { repo, id, post, preview, store, changes, add, calls } = setup(t);
  const automatic = { kinds: ['resume'], primaryOnly: true };
  const skipped = async (reason: RegExp) => {
    const response = await post('preview', automatic);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.match(result.skipped, reason);
    assert.equal(result.token, undefined);
  };
  await skipped(/포트폴리오/);
  // 일반 이력서의 직무가 무관하면 전체 복사하지 않는다.
  store.createResume('일반 이력서', {
    version: 1,
    basics: { name: '가상 지원자', links: [] },
    sections: [{ id: 'skill', kind: 'skills', title: '기술', entries: [{ id: 'item', title: 'Figma', bullets: [] }] }],
  });
  await skipped(/포트폴리오/);
  careerGraph(`${store.path}.career.lbug`, (c) => saveItem(c, undefined, { categoryId: 'education', name: '가상 학교', comment: '' }));
  await skipped(/포트폴리오/);
  const unrelated = await preview({ kinds: ['resume'] });
  assert.equal((await post('save', { token: unrelated.token, primaryOnly: true })).status, 422);
  add();
  assert.equal((await post('preview', { ...automatic, providerId: 'test' })).status, 400);
  assert.equal((await post('preview', { ...automatic, kinds: ['resume', 'career'] })).status, 400);
  const first = await preview(automatic);
  const second = await preview(automatic);
  assert.equal(first.documents.length, 1);
  assert.match(JSON.stringify(first.documents[0]), /배포 자동화/);
  const saved = await post('save', { token: first.token, primaryOnly: true });
  assert.equal(saved.status, 201);
  assert.equal((await post('save', { token: second.token })).status, 409);
  await skipped(/이미 연결/);
  assert.deepEqual(changes, (await saved.json()).ids);
  assert.deepEqual(changes, [repo.resumeForJob(id)]);
  assert.equal(repo.documentsForJob(id).length, 1);
  assert.equal(calls.length, 0);
});

test('공고 자동 생성 중 이력서를 연결하거나 초안을 임시 저장하면 기존 작업을 유지한다', async (t) => {
  const { repo, id, post, preview, store, changes, add } = setup(t);
  add();
  const automatic = { kinds: ['resume'], primaryOnly: true };
  const { token } = await preview(automatic);
  const existing = store.createResume('작성한 이력서', sampleResume, '지원 이력서');
  repo.attachDocument(id, existing.id);
  assert.equal((await post('save', { token, primaryOnly: true })).status, 409);
  assert.match((await (await post('preview', automatic)).json()).skipped, /이미 연결/);
  repo.detachDocument(id, existing.id);
  const manual = await preview({ kinds: ['career'] });
  const saved = await post('checkpoint', { token: manual.token, edits: {} });
  assert.equal(saved.status, 200);
  assert.equal((await post('save', { token, primaryOnly: true })).status, 409);
  assert.match((await (await post('preview', automatic)).json()).skipped, /초안/);
  assert.equal((await (await post('restore', {})).json()).revision, (await saved.json()).revision);
  assert.equal(repo.resumeForJob(id), null);
  assert.deepEqual(changes, []);
});
