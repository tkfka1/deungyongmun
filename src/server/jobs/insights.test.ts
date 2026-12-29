import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { JobInsight } from '../../shared/job.js';
import type { Resume } from '../../shared/resume.js';
import type { CompletionRequest } from '../ai/types.js';
import { careerGraph, saveItem } from '../career/graph.js';
import { Store } from '../db.js';
import { createJobsModule } from './index.js';
import { JobsRepo } from './repo.js';

const data: Resume = {
  version: 1,
  basics: { name: '지원자', links: [] },
  sections: [{ id: 'skills', title: '사용 기술', kind: 'skills', entries: [{ id: 'e', title: 'Redis', bullets: [] }] }],
};
const clock = new Date('2026-08-15T00:00:00Z');
const input = { providerId: 'test', model: 'test:small' };
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'dym-insights-'));
  const store = Store.open(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const jobs = createJobsModule({ now: () => clock });
  jobs.migrate(store.db);
  const repo = new JobsRepo(store.db);
  store.seedIfEmpty();
  const row = repo.insert({
    company: '예시 회사',
    title: '개발자',
    description: 'Kotlin 개발\nRedis 운영',
    source: 'manual',
    sourceId: null,
    experience: null,
    url: null,
    location: null,
    fitScore: null,
  });
  assert.equal(row.kind, 'added');
  const id = row.job.id;
  const calls: CompletionRequest[] = [];
  const fake = {
    reportedModel: undefined as string | undefined,
    run: () =>
      JSON.stringify({
        requirements: [
          { index: 0, kind: 'required' },
          { index: 1, kind: 'preferred' },
        ],
      }),
    async complete(req: CompletionRequest) {
      calls.push(req);
      return { text: fake.run(), providerId: 'test', model: req.model ?? null, reportedModel: fake.reportedModel };
    },
  };
  const app = jobs.routes({ config: { host: 'localhost', account: null, dataDir: dir }, store, db: store.db, ai: fake });
  const post = (body: unknown = input) =>
    app.request(`/${id}/insights`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const list = async (): Promise<JobInsight[]> => {
    const res = await app.request('/insights');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('Cache-Control') ?? '', /no-store/);
    return res.json();
  };
  const career = (name = 'Kotlin') =>
    careerGraph(`${store.path}.career.lbug`, (c) => saveItem(c, undefined, { categoryId: 'skills', name, detail: '비공개 고객명', comment: '사적인 기록' }));
  return { id, repo, store, app, post, list, career, calls, fake };
}

test('공고 목록은 가상 인물과 연결하지 않은 이력서를 맞춤 문서로 표시하지 않는다', async (t) => {
  const { id, repo, store, list, post, calls } = setup(t);
  const [empty] = await list();
  assert.equal(empty.level, 'unknown');
  assert.equal(empty.basis, 'portfolio');
  assert.equal(empty.score, null);
  assert.equal(empty.resumeId, null);
  assert.equal((await post()).status, 422);
  assert.equal(calls.length, 0);
  const general = store.createResume('공통', data);
  const [fallback] = await list();
  assert.deepEqual(fallback.matched, ['Redis']);
  assert.equal(fallback.basis, 'resume');
  assert.equal((await (await post()).json()).basis, 'resume');
  assert.equal(fallback.resumeId, null);
  const extra = store.createResume('붙임', data, '경력기술서');
  repo.attachDocument(id, extra.id);
  assert.equal((await list())[0].resumeId, null);
  const second = store.createResume('직무용', data, '지원용 이력서');
  repo.attachDocument(id, second.id);
  store.saveSubmissionPdf(second.id, 'test.pdf', new Uint8Array([1]));
  const [linked] = await list();
  assert.equal(linked.documentCount, 2);
  assert.equal(linked.resumeId, second.id);
  assert.equal(linked.hasSubmissionPdf, true);
  repo.setPrimaryDocument(id, general.id);
  const [primary] = await list();
  assert.equal(primary.documentCount, 3);
  assert.equal(primary.resumeTitle, '공통');
  assert.equal(primary.hasSubmissionPdf, false);
  assert.equal(primary.score, null);
});

test('경력과 기술을 비교하되 인턴, 중복 기간, 만료 자격, 개인 메모는 근거에서 뺀다', async (t) => {
  const { id, repo, store, list } = setup(t);
  careerGraph(`${store.path}.career.lbug`, (c) => {
    const add = (name: string, start: string, end: string, categoryId = 'experience') =>
      saveItem(c, undefined, { categoryId, name, period: { start, end, ongoing: false }, comment: 'Docker' });
    add('가상 회사', '2024-01', '2025-12');
    add('예시 회사', '2024-06', '2025-12');
    add('가상 회사 인턴', '2022-01', '2023-12');
    add('CKA', '2023-01', '2025-12', 'certifications');
    saveItem(c, undefined, { categoryId: 'projects', name: '구축', detail: 'Terraform으로 EKS를 구축했습니다. 개인 메모: Redis', comment: '' });
  });
  repo.update(id, { experience: '경력 3년 이상', description: '필수 요건\nDocker 또는 Kubernetes\nIaC\n우대사항\nCKA\nRedis\n지원 검토 메모\nPython 필수' });
  const [info] = await list();
  assert.deepEqual(info.matched, ['Kubernetes', 'IaC']);
  assert.deepEqual(info.missing, ['경력 3년 이상', 'CKA', 'Redis']);
  assert.equal(info.level, 'check');
  assert.match(info.summary, /경력은 2년/);
  repo.update(id, { experience: null, description: '협업을 잘하는 분' });
  assert.equal((await list())[0].score, null);
});

test('공고만 AI로 분류하고 선택한 모델과 결과를 보관한다. 공고나 포트폴리오가 바뀌면 다시 계산한다', async (t) => {
  const { id, repo, store, post, list, career, calls, fake } = setup(t);
  career();
  repo.update(id, { description: 'Kotlin 개발\nRedis 운영\n담당자 hiring@example.com\n지원 검토 메모\n개인 기록' });
  const [local] = await list();
  assert.equal(local.score, 50);
  assert.equal(local.source, 'local');
  assert.equal(calls.length, 0);
  fake.reportedModel = 'test:small-v2';
  const res = await post();
  assert.equal(res.status, 200);
  const analysis = (await res.json()) as JobInsight;
  assert.equal(analysis.source, 'ai');
  assert.equal(analysis.basis, 'portfolio');
  assert.equal(analysis.score, 80);
  assert.equal(analysis.level, 'possible');
  assert.equal(analysis.model, input.model);
  assert.equal(analysis.reportedModel, fake.reportedModel);
  assert.equal(calls[0].reportModel, true);
  assert.equal(analysis.providerId, input.providerId);
  assert.match(analysis.summary, /Kotlin.*Redis/);
  assert.equal(calls[0].model, input.model);
  assert.equal(calls[0].providerId, input.providerId);
  assert.match(calls[0].prompt, /Kotlin/);
  assert.doesNotMatch(calls[0].prompt, /사적인|고객명|개인 기록|담당자|example|가상|@/);
  assert.deepEqual((await list())[0], analysis);
  assert.equal(calls.length, 1);
  fake.run = () => JSON.stringify({ requirements: [{ index: 42, kind: 'required' }] });
  assert.equal((await post()).status, 502);
  assert.deepEqual((await list())[0], analysis);
  store.createResume('별도 자료', data, '포트폴리오');
  assert.equal((await list())[0].source, 'ai');
  career('Redis');
  const [changed] = await list();
  assert.equal(changed.source, 'local');
  assert.equal(changed.reportedModel, undefined);
  assert.equal(changed.score, 100);
  fake.run = () => JSON.stringify({ requirements: [{ index: 0, kind: 'required' }] });
  assert.equal((await post()).status, 200);
  repo.update(id, { description: 'Kotlin 개발\nRedis 운영\nAWS 사용' });
  assert.equal((await list())[0].source, 'local');
  repo.delete(id);
  assert.equal(store.db.prepare('SELECT 1 FROM job_insights').get(), undefined);
});

test('명시적으로 선택하지 않은 모델이나 잘못된 입력은 전달하지 않고 분석 도중 변경된 공고에는 저장하지 않는다', async (t) => {
  const { id, repo, post, list, career, calls, fake } = setup(t);
  career();
  for (const body of [{}, { providerId: '' }, { providerId: '--wrong!' }, { ...input, model: '-env' }, { ...input, prompt: '비공개' }])
    assert.equal((await post(body)).status, 400);
  assert.equal(calls.length, 0);
  fake.run = () => {
    repo.update(id, { description: 'TypeScript 사용' });
    return '{"requirements":[{"index":0,"kind":"required"}]}';
  };
  assert.equal((await post()).status, 409);
  const [fresh] = await list();
  assert.equal(fresh.source, 'local');
  assert.deepEqual(fresh.missing, ['TypeScript']);
  const other = setup(t);
  assert.equal((await other.list())[0].level, 'unknown');
  repo.delete(id);
  assert.equal((await post()).status, 404);
});

test('숨긴 공고도 비교하며 2년 11개월은 최소 3년을 충족하지 않는다. 연차만 맞을 때는 확률처럼 표시하지 않는다', async (t) => {
  const { repo, id, list, store } = setup(t);
  careerGraph(`${store.path}.career.lbug`, (c) =>
    saveItem(c, undefined, { categoryId: 'experience', name: '예시 회사', period: { start: '2023-10', end: '', ongoing: true }, comment: '' }),
  );
  repo.update(id, { status: 'hidden', description: '경력 3년 이상' });
  const [insight] = await list();
  assert.equal(insight.level, 'check');
  assert.match(insight.summary, /2년 11개월/);
  assert.deepEqual(insight.missing, ['경력 3년 이상']);
  repo.update(id, { description: '경력 2년 이상' });
  assert.equal((await list())[0].score, null);
  repo.update(id, { description: '주요 업무\nKubernetes 서비스 운영\n지원 경험\nPython 자동화' });
  assert.deepEqual((await list())[0].missing, ['Python', 'Kubernetes']);
});

test('예시로 점수를 만들지 않으며 대표가 없으면 화면에 표시하는 연결 이력서로 요건을 비교한다', async (t) => {
  const { id, repo, store, app } = setup(t);
  const detail = async () => (await app.request(`/${id}`)).json();
  const review = async () => (await app.request(`/${id}/requirements`)).json();
  assert.equal((await detail()).fit, null);
  assert.equal((await review()).resumeTitle, null);
  const attached = store.createResume('직무별 지원서', data, '맞춤 이력서');
  repo.attachDocument(id, attached.id);
  assert.equal((await detail()).fit.resumeId, attached.id);
  assert.equal((await review()).resumeTitle, attached.title);
  const open = await app.request(`/${id}/resume`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(open.status, 200);
  assert.equal((await open.json()).resumeId, attached.id);
  assert.equal(repo.documentsForJob(id).length, 1);
});

test('제품 소개와 채용 안내는 직무 요건이 되지 않고 서비스 메시와 게이트웨이 경험을 구분한다', async (t) => {
  const { id, repo, store, list, post, calls } = setup(t);
  careerGraph(`${store.path}.career.lbug`, (c) =>
    saveItem(c, undefined, {
      categoryId: 'projects',
      name: '접속 관리',
      comment: '',
      detail: 'EKS에 Istio를 구축했습니다. API 게이트웨이를 운영했습니다. AI Gateway 도입 예정. Linkerd 경험이 없음.',
    }),
  );
  repo.update(id, {
    title: 'DevOps Engineer',
    description: [
      '데브옵스 직무',
      '기술 조직의 채용입니다.',
      '주요 업무',
      '이커머스 AI 마케팅 서비스의 EKS 운영',
      '서비스 메쉬와 API Gateway 구축',
      '우대 사항',
      'AI Gateway, Linkerd',
      '담당자 예시',
      '개인 메모',
      '',
      'Java 면접 준비',
    ].join('\n'),
  });
  const [result] = await list();
  assert.deepEqual(result.matched, ['EKS', '서비스 메시', 'API Gateway']);
  assert.deepEqual(result.missing, ['Linkerd', 'AI Gateway']);
  assert.equal(result.level, 'strong');
  assert.equal((await post()).status, 200);
  assert.doesNotMatch(calls[0].prompt, /조직의 채용|담당자|메모|면접/);
  repo.update(id, { description: '마케팅 경험 필수\nService Mesh 운영\n커머스 경험이 있는 분' });
  const [next] = await list();
  assert.deepEqual(next.matched, ['서비스 메시']);
  assert.deepEqual(next.missing, ['마케팅', '커머스']);
});

test('가져온 이력서에서도 만료된 자격과 미취득 자격, 미래의 근무 기간을 제외한다', async (t) => {
  const { id, repo, store, list } = setup(t);
  const resume = structuredClone(data);
  resume.sections.push(
    {
      id: 'cert',
      kind: 'certifications',
      title: '자격증',
      entries: [
        { id: 'old', title: 'CKA', period: '2023.03 ~ 2025.03', bullets: [] },
        { id: 'pending', title: 'CKS', subtitle: '취득 예정', bullets: [] },
        { id: 'current', title: 'CKAD', period: '2026.01 ~ 2028.01', bullets: [] },
      ],
    },
    {
      id: 'work',
      kind: 'experience',
      title: '경력',
      entries: [{ id: 'future', title: '가상 기업', period: '2025.09 ~ 2030.09', bullets: [] }],
    },
  );
  store.createResume('내 이력서', resume);
  repo.update(id, { description: '필수 요건\n경력 3년 이상\nCKA, CKAD, CKS' });
  const [result] = await list();
  assert.deepEqual(result.matched, ['CKAD']);
  assert.deepEqual(result.missing, ['CKA', 'CKS', '경력 3년 이상']);
  assert.match(result.summary, /경력은 1년/);
});

test('공고 제목이나 확인할 수 없는 근무 기간만으로는 일치율을 표시하지 않고 AI에 보내지 않는다', async (t) => {
  const { id, repo, list, career, post, calls } = setup(t);
  career();
  repo.update(id, { title: 'Kotlin 개발자', description: '' });
  assert.equal((await list())[0].score, null);
  assert.equal((await post()).status, 422);
  repo.update(id, { title: '개발자', description: '경력 3년 이상' });
  assert.equal((await list())[0].score, null);
  assert.equal((await post()).status, 422);
  assert.equal(calls.length, 0);
});

test('연월일이 명시된 마감만 표시하고 접수 시작일이나 개인 메모는 제외한다', async (t) => {
  const { id, repo, list, career, post } = setup(t);
  career();
  async function deadline(text: string) {
    repo.update(id, { description: `Kotlin 개발\nRedis 운영\n${text}` });
    return (await list())[0].deadline;
  }
  assert.equal(await deadline('접수 기한은 2025년 8월 7일 23시 59분입니다.'), '2025-08-07');
  assert.equal((await (await post()).json()).deadline, '2025-08-07');
  assert.equal(await deadline('지원 기간은 2025년 9월 14일 18:00까지입니다.'), '2025-09-14');
  assert.equal(await deadline('마감일: 2025.05.01'), '2025-05-01');
  assert.equal(await deadline('접수 기간: 2025-08-10 ~ 2025-08-31'), null);
  assert.equal(await deadline('지원 검토 메모\n마감 2025.05.01'), null);
  assert.equal(await deadline('마감 2025/02/30'), null);
  assert.equal(await deadline('마감 2025/02/18\n마감 2025/03/20'), null);
});

test('AI 사용 한도에 도달하면 이전 결과를 유지하고 내부 오류 정보는 응답에 싣지 않는다', async (t) => {
  const { career, post, list, fake } = setup(t);
  career();
  assert.equal((await post()).status, 200);
  const before = await list();
  for (const message of ['monthly usage limit', 'rate_limit_exceeded', 'HTTP 429']) {
    fake.run = () => {
      throw new Error(`${message} private-id`);
    };
    const res = await post();
    assert.equal(res.status, 429);
    const body = await res.json();
    assert.match(body.error, /사용 한도/);
    assert.doesNotMatch(body.error, /private-id/);
    assert.deepEqual(await list(), before);
  }
});

test('클라우드 운영은 실제 구축 기록으로 확인하고 다른 공급자나 자격 취득으로 확대하지 않는다', async (t) => {
  const { id, store, repo, list } = setup(t);
  repo.update(id, { title: '개발자', description: '필수 조건\n클라우드 운영 경험\n우대 사항\nAzure 인프라 관리\nAWS 자격증' });
  careerGraph(store.path + '.career.lbug', (c) => saveItem(c, undefined, { categoryId: 'projects', name: '이전 계획', detail: 'AWS 도입 예정', comment: '' }));
  assert.deepEqual((await list())[0].matched, []);
  careerGraph(store.path + '.career.lbug', (c) =>
    saveItem(c, undefined, { categoryId: 'experience', name: '예시 회사', detail: 'AWS에서 주문 시스템을 운영했습니다.', comment: '' }),
  );
  const [next] = await list();
  assert.deepEqual(next.matched, ['클라우드']);
  assert.deepEqual(next.missing, ['Azure', '인프라', 'AWS 자격']);
});
