import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import sharp from 'sharp';
import { collectItems, validateResume } from '../shared/resume.js';
import { portfolioRevision, registerAgentTools } from './agentTools.js';
import { profileGraph } from './career/graph.js';
import { Store } from './db.js';
import { JobsRepo, migrateJobs } from './jobs/repo.js';
import type { FetchLike } from './jobs/wanted.js';
import { savedProfile } from './onboarding/index.js';

async function setup(
  t: TestContext,
  write = true,
  fetch: FetchLike = async () => {
    throw new Error('unexpected fetch');
  },
) {
  const dir = mkdtempSync(join(tmpdir(), 'dym-agent-'));
  const store = Store.open(dir);
  migrateJobs(store.db);
  const jobs = new JobsRepo(store.db);
  const events: string[] = [];
  const server = new McpServer({ name: 'dym', version: '1' });
  registerAgentTools(server, { store, jobs, write, fetch, publish: (name) => events.push(name) });
  const client = new Client({ name: 'agent', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await server.connect(a);
  await client.connect(b);
  const call = async (name: string, input: Record<string, unknown> = {}, error = false) => {
    const result = await client.callTool({ name, arguments: input });
    const value = (result.content as { text: string }[])[0].text;
    assert.equal(Boolean(result.isError), error, name + ' ' + value);
    return error ? value : JSON.parse(value);
  };
  return { store, jobs, client, call, events };
}

const posting = { title: 'SRE', company: '테스트 회사', description: '배포 자동화와 장애 대응', url: 'https://example.com/jobs/4' };
const resume = {
  title: '지원용 이력서',
  data: {
    version: 1,
    template: 'report',
    sections: [{ kind: 'experience', title: '경력', entries: [{ title: '회사', bullets: [{ text: '배포 절차를 개선했습니다.' }] }] }],
  },
};

test('읽기 연결과 편집 연결의 도구 목록, 권한 힌트와 입력 스키마를 분리한다', async (t) => {
  const reader = await setup(t, false);
  const editor = await setup(t);
  const tools = (await reader.client.listTools()).tools;
  const external = ['search_company_jobs', 'search_wanted_jobs', ...(process.env.DYM_SARAMIN_ACCESS_KEY?.trim() ? ['search_saramin_jobs'] : [])].sort();
  assert.deepEqual(tools.map(({ name }) => name).sort(), ['get_career_interview', 'get_resume_format', 'screen_job', 'search_jobs', ...external].sort());
  assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint && !tool.annotations.destructiveHint));
  assert.deepEqual(
    tools
      .filter((tool) => tool.annotations?.openWorldHint)
      .map(({ name }) => name)
      .sort(),
    external,
  );
  await reader.call('register_job', posting, true);
  assert.equal(reader.jobs.all().length, 0);
  const available = (await editor.client.listTools()).tools;
  assert.equal(available.length, tools.length + 8);
  assert.ok(available.every((tool) => tool.inputSchema.additionalProperties === false));
  assert.deepEqual(
    available
      .filter((tool) => !tool.annotations?.readOnlyHint)
      .map(({ name }) => name)
      .sort(),
    ['add_career_memo', 'register_job', 'save_career_interview', 'save_job_cover', 'save_portfolio_item', 'save_resume', 'save_resume_note'],
  );
  await editor.call('register_job', { ...posting, profileId: 'other' }, true);
  await editor.call('get_resume_format', { profileId: 'other' }, true);
  assert.equal(editor.jobs.all().length, 0);
});

test('경력 인터뷰는 수정 권한과 명시적 승인, 최신 revision을 요구하고 성공할 때만 알린다', async (t) => {
  const reader = await setup(t, false);
  const view = await reader.call('get_career_interview');
  assert.equal(view.write, false);
  assert.match(view.guide, /읽기 전용/);
  await reader.call('save_career_interview', { expectedRevision: view.revision, confirmed: true, role: '개발' }, true);
  assert.deepEqual(await reader.call('get_career_interview'), view);
  assert.deepEqual(reader.events, []);

  const { call, events } = await setup(t);
  const first = await call('get_career_interview');
  assert.equal(first.write, true);
  assert.equal(first.next.topic, 'role');
  assert.match(first.guide, /승인/);
  assert.match(first.guide, /save_portfolio_item/);
  await call('get_career_interview', { profileId: 'another' }, true);
  const save = 'save_career_interview';
  const approved = { expectedRevision: first.revision, confirmed: true };
  for (const invalid of [
    approved,
    { expectedRevision: first.revision, role: '개발' },
    { confirmed: true, role: '개발' },
    { ...approved, role: '개발', confirmed: false },
    { ...approved, role: '개발', confirmed: 'true' },
    { ...approved, role: '개발', profileId: 'another' },
    { ...approved, skipped: ['unknown'] },
    { ...approved, skipped: ['skills', 'skills'] },
  ])
    await call(save, invalid, true);
  assert.deepEqual(await call('get_career_interview'), first);
  assert.deepEqual(events, []);
  const updated = await call(save, { ...approved, role: '서비스 개발', skipped: ['location'] });
  assert.equal(updated.next.topic, 'level');
  assert.notEqual(updated.revision, first.revision);
  assert.deepEqual(updated.skipped, ['location']);
  assert.equal(JSON.parse(await call(save, { ...approved, role: '운영' }, true)).status, 409);
  assert.deepEqual(await call('get_career_interview'), { ...updated, write: true, guide: first.guide });
  const resumed = await call(save, { confirmed: true, expectedRevision: updated.revision, skipped: [] });
  assert.equal(resumed.next.topic, 'location');
  assert.equal(resumed.role, '서비스 개발');
  assert.deepEqual(events, ['career.updated', 'career.updated']);
});

test('경력 인터뷰는 포트폴리오 보완 후 다음 질문으로 넘어가며 기본 정보와 항목 원문, 코멘트를 반환하지 않는다', async (t) => {
  const { store, call } = await setup(t);
  savedProfile(store.db);
  store.db
    .prepare('INSERT INTO app_settings (key,value) VALUES (?,?)')
    .run('profile.basics', JSON.stringify({ name: '가상 사용자', email: 'a@example.org', links: [] }));
  const { revision } = await call('get_career_interview');
  const goals = await call('save_career_interview', {
    confirmed: true,
    expectedRevision: revision,
    role: '개발',
    location: '서울',
    level: 'experienced',
    skipped: ['experience'],
  });
  assert.equal(goals.next.topic, 'projects');
  const project = { categoryId: 'projects', name: '결제 서비스' };
  const item = await call('save_portfolio_item', { ...project, appendComment: '비공개 코멘트' });
  const followUp = await call('get_career_interview');
  assert.equal(followUp.next.itemId, item.id);
  assert.equal(followUp.next.topic, 'projects');
  assert.notEqual(followUp.revision, goals.revision);
  const stale = await call('save_career_interview', { confirmed: true, expectedRevision: goals.revision, skipped: [] }, true);
  assert.equal(JSON.parse(stale).status, 409);
  await call('save_portfolio_item', { ...project, id: item.id, expectedRevision: item.revision, detail: '정산 배치를 개선했습니다.' });
  const next = await call('get_career_interview');
  assert.equal(next.next.topic, 'skills');
  assert.doesNotMatch(JSON.stringify([goals, followUp, stale, next]), /비공개 코멘트|가상 사용자|a@example.org|정산 배치/);
});

test('원티드 검색은 고정 주소만 사용하고 URL을 등록할 때는 요청을 보내지 않는다', async (t) => {
  const urls: string[] = [];
  const { call, jobs, events } = await setup(t, true, async (url, init) => {
    urls.push(url);
    assert.equal(init.redirect, 'error');
    if (urls.length === 2) return new Response('', { status: 403 });
    return Response.json({ data: [{ id: 123, position: '개발자', company: { name: '공개 공고' } }] });
  });
  const { listings } = await call('search_wanted_jobs', { keyword: '개발&years=10', years: 3 });
  const url = new URL(urls[0]);
  assert.equal(url.origin + url.pathname, 'https://www.wanted.co.kr/api/v4/jobs');
  assert.equal(url.searchParams.get('years'), '3');
  assert.equal(url.searchParams.get('keyword'), '개발&years=10');
  assert.equal(jobs.all().length, 0);
  const job = await call('register_job', listings[0]);
  assert.equal(job.hasDescription, false);
  assert.equal(jobs.get(job.id)?.sourceId, '123');
  const complete = { ...listings[0], description: '원문' };
  const mismatch = await call('register_job', { ...complete, title: '다른 공고' });
  assert.equal(mismatch.filledDescription, false);
  assert.equal(jobs.get(job.id)?.description, '');
  const filled = await call('register_job', complete);
  assert.equal(filled.created, false);
  assert.equal(filled.hasDescription, true);
  assert.equal(filled.filledDescription, true);
  await call('register_job', { ...complete, description: '수정 시도' });
  assert.equal(jobs.get(job.id)?.description, complete.description);
  assert.deepEqual(events, ['job.created', 'job.updated']);
  await call('register_job', posting);
  assert.equal(urls.length, 1);
  await call('register_job', { ...posting, url: 'javascript:alert(1)' }, true);
  await call('register_job', { ...posting, url: 'https://a:b@example.com/' }, true);
  await call('search_wanted_jobs', { keyword: '웹', url: 'https://example.org' }, true);
  assert.match(await call('search_wanted_jobs', { keyword: '웹' }, true), /403/);
  assert.equal(urls.length, 2);
});

const samplePhoto = () =>
  sharp({ create: { width: 40, height: 32, channels: 3, background: 'green' } })
    .png()
    .toBuffer();

test('편집 연결은 해당 프로필 공고의 실제 이미지만 저장하고 교체 전에 버전을 확인한다', async (t) => {
  const { jobs, call, events } = await setup(t);
  const reader = await setup(t, false);
  const other = await setup(t);
  const { id: jobId, hasCover } = await call('register_job', posting);
  assert.equal(hasCover, false);
  const photo = { jobId, kind: 'posting', sourceUrl: posting.url, mimeType: 'image/png', data: (await samplePhoto()).toString('base64') };
  await reader.call('save_job_cover', photo, true);
  await other.call('save_job_cover', photo, true);
  await call('save_job_cover', { ...photo, data: posting.url }, true);
  const { cover } = await call('save_job_cover', photo);
  assert.deepEqual(cover, jobs.get(jobId)?.cover);
  assert.ok(cover);
  assert.equal(cover.sourceUrl, posting.url);
  assert.ok(!('data' in cover));
  await call('save_job_cover', photo, true);
  const change = { ...photo, kind: 'company', expectedRevision: cover.revision };
  const next = await call('save_job_cover', change);
  assert.notEqual(next.cover.revision, cover.revision);
  await call('save_job_cover', change, true);
  assert.equal(jobs.get(jobId)?.cover?.kind, 'company');
  assert.deepEqual(events, ['job.created', 'job.updated', 'job.updated']);
});

test('원티드 검색 결과를 등록할 때 서버가 확인한 회사 이미지만 한 번 저장한다', async (t) => {
  const urls: string[] = [];
  const origin = 'https://static.wanted.co.kr/images/company/50/sample_photo.png';
  const { jobs, call } = await setup(t, true, async (url) => {
    urls.push(url);
    if (url === origin) return new Response(new Uint8Array(await samplePhoto()), { headers: { 'Content-Type': 'image/png' } });
    return Response.json({ data: [{ id: 12, position: '개발', company: { name: '예시', id: 50 }, title_img: { origin } }] });
  });
  const { listings } = await call('search_wanted_jobs', { keyword: '개발' });
  assert.ok(!('titlePhoto' in listings[0]));
  await call('register_job', { ...listings[0], titlePhoto: origin }, true);
  const job = await call('register_job', listings[0]);
  assert.equal(job.hasCover, true);
  const saved = jobs.get(job.id)?.cover;
  assert.equal(saved?.kind, 'company');
  assert.equal(saved?.sourceUrl, listings[0].url);
  await call('register_job', listings[0]);
  assert.deepEqual(urls.slice(1), [origin]);
});

test('저장 공고를 프로필 안에서만 검색하고 중복 등록은 기존 내용을 보존한다', async (t) => {
  const { jobs, call, events } = await setup(t);
  const other = await setup(t);
  const job = await call('register_job', posting);
  const duplicate = await call('register_job', { ...posting, description: '변경', url: posting.url + '?utm_source=test' });
  assert.equal(job.created, true);
  assert.equal(duplicate.created, false);
  assert.equal(job.id, duplicate.id);
  assert.equal(jobs.get(job.id)?.description, posting.description);
  assert.equal((await call('search_jobs', { keyword: '장애' }))[0].id, job.id);
  assert.deepEqual(await call('search_jobs', { keyword: '%' }), []);
  assert.deepEqual(await call('search_jobs', { keyword: 'SRE', status: 'hidden' }), []);
  assert.deepEqual(await other.call('search_jobs', { keyword: 'SRE' }), []);
  await other.call('save_resume', { ...resume, jobId: job.id }, true);
  assert.equal(other.store.listResumes().length, 0);
  assert.deepEqual(events, ['job.created']);
});

test('이력서 한 건을 공고에 연결하고 편집 시 지원 기록의 다음 버전을 남기며 기존 제출용 PDF를 유지한다', async (t) => {
  const { jobs, store, call, events } = await setup(t);
  store.addDocumentType('자기소개서');
  savedProfile(store.db);
  store.db.prepare('INSERT INTO app_settings (key,value) VALUES (?,?)').run('profile.basics', JSON.stringify({ name: '테스트 사용자', links: [] }));
  const { id: jobId } = await call('register_job', posting);
  const { documentTypes, example } = await call('get_resume_format');
  assert.deepEqual(documentTypes, ['이력서', '자기소개서']);
  const intro = await call('save_resume', { ...example, jobId, documentType: '자기소개서' });
  assert.equal(intro.primary, false);
  assert.equal(jobs.resumeForJob(jobId), null);
  const application = jobs.createApplication({
    jobId,
    company: posting.company,
    title: posting.title,
    status: '지원 예정',
    appliedAt: null,
    nextStep: '',
    note: '',
    resumeId: null,
  });
  const saved = await call('save_resume', { ...resume, jobId });
  assert.equal(saved.primary, true);
  const initial = store.getResume(saved.id)!;
  assert.equal(validateResume(initial.data), null);
  assert.equal(initial.data.basics.name, '테스트 사용자');
  assert.equal(collectItems(initial.data).size, 1);
  assert.ok(store.saveSubmissionPdf(saved.id, 'resume.pdf', Uint8Array.from([1, 2, 3])));
  const revise = { ...resume, jobId, id: saved.id, title: '업데이트' };
  await call('save_resume', revise, true);
  const updated = await call('save_resume', {
    ...revise,
    expectedUpdatedAt: initial.updatedAt,
    data: { ...initial.data, basics: undefined, template: undefined },
  });
  assert.equal(updated.hasSubmissionPdf, true);
  assert.deepEqual(Array.from(store.getSubmissionPdf(saved.id)!.content), [1, 2, 3]);
  assert.equal(store.getResume(saved.id)?.data.template, 'report');
  assert.equal(store.getResume(saved.id)?.title, revise.title);
  assert.equal(jobs.getApplication(application.id)?.status, '지원 예정');
  const versions = store.db.prepare('SELECT title, data, content FROM application_versions WHERE application_id=? ORDER BY version').all(application.id);
  assert.deepEqual(JSON.parse(String(versions[0].data)), initial.data);
  assert.deepEqual(versions[1].content, Uint8Array.from([1, 2, 3]));
  assert.equal(versions[2].content, null);
  assert.equal(store.getResume(intro.id)?.updatedAt, intro.updatedAt);
  assert.equal(store.getResume(intro.id)?.data.sections[0]?.title, example.data.sections[0]?.title);
  assert.equal(store.getResume(intro.id)?.data.sections[0]?.entries[0]?.title, example.data.sections[0]?.entries[0]?.title);
  assert.equal(store.getResume(intro.id)?.data.template, example.data.template);
  assert.deepEqual(
    versions.map((row) => row.title),
    [resume.title, resume.title, revise.title],
  );
  await call('save_resume', { ...revise, expectedUpdatedAt: 'stale' }, true);
  const extra = await call('save_resume', { ...resume, title: '대안', jobId });
  assert.equal(extra.primary, false);
  assert.equal(jobs.resumeForJob(jobId), saved.id);
  assert.equal(jobs.documentsForJob(jobId).length, 3);
  assert.deepEqual(events, [
    'job.created',
    'document.created',
    'job.updated',
    'document.created',
    'job.updated',
    'document.updated',
    'document.created',
    'job.updated',
  ]);
});

test('서로 다른 공고에 공유된 문서는 수정하지 않고 새 맞춤 문서를 연결한다', async (t) => {
  const { jobs, store, call } = await setup(t);
  const first = await call('register_job', posting);
  const second = await call('register_job', { ...posting, title: '다른 공고', url: 'https://example.com/jobs/5' });
  const { id, updatedAt } = await call('save_resume', { ...resume, jobId: first.id });
  jobs.attachDocument(second.id, id);
  const edit = { ...resume, title: '수정 시도', jobId: second.id };
  await call('save_resume', { ...edit, id, expectedUpdatedAt: updatedAt }, true);
  const copy = await call('save_resume', edit);
  assert.equal(store.getResume(id)?.title, resume.title);
  assert.equal(jobs.resumeForJob(first.id), id);
  assert.equal(jobs.resumeForJob(second.id), copy.id);
});

test('이력서 형식 오류와 잘못된 연결은 저장하지 않고 연결 실패 시 부분 저장을 취소한다', async (t) => {
  const { store, call, events } = await setup(t);
  const { id: jobId } = await call('register_job', posting);
  const { id, updatedAt } = await call('save_resume', resume);
  await call('save_resume', { ...resume, id, expectedUpdatedAt: updatedAt, jobId }, true);
  await call('save_resume', { ...resume, documentType: '없는 탭' }, true);
  const sentence = { id: 'duplicate', text: '문장' };
  for (const patch of [
    { template: 'other' },
    { sections: [] },
    { sections: [{ title: '경력', kind: 'experience', entries: [{ title: '', bullets: [sentence, sentence] }] }] },
  ]) {
    await call('save_resume', { ...resume, data: { ...resume.data, ...patch } }, true);
  }
  store.db.exec("CREATE TRIGGER reject_link BEFORE INSERT ON job_resumes BEGIN SELECT RAISE(ABORT,'internal error'); END");
  const error = await call('save_resume', { ...resume, jobId }, true);
  assert.doesNotMatch(error, /internal error/);
  assert.deepEqual(events, ['job.created', 'document.created']);
  assert.equal(store.listResumes().length, 1);
});

test('문장 메모를 편집할 때 최신 상태를 확인하고 기존 메모를 고아로 만드는 저장을 거절한다', async (t) => {
  const { call, store } = await setup(t);
  const other = await setup(t);
  const { id, updatedAt } = await call('save_resume', resume);
  const [itemId] = collectItems(store.getResume(id)!.data).keys();
  const note = { resumeId: id, itemId, comment: '원문 확인' };
  await call('save_resume_note', { ...note, itemId: 'missing' }, true);
  const created = await call('save_resume_note', note);
  const [read] = await call('list_resume_notes', { resumeId: id });
  assert.equal(read.revision, created.revision);
  assert.equal(read.text, resume.data.sections[0].entries[0].bullets[0].text);
  await call('save_resume_note', { ...note, comment: '확인 완료' }, true);
  await call('save_resume_note', { ...note, comment: '확인 완료', expectedRevision: created.revision });
  await call('save_resume_note', { ...note, expectedRevision: created.revision }, true);
  await call('save_resume', { ...resume, id, expectedUpdatedAt: updatedAt }, true);
  assert.equal(store.listAnnotations(id)[0].comment, '확인 완료');
  await other.call('list_resume_notes', { resumeId: id }, true);
  await other.call('save_resume_note', note, true);
  await other.call('save_resume', { ...resume, id, expectedUpdatedAt: updatedAt }, true);
});

test('포트폴리오 항목은 원문과 코멘트를 노출하지 않고 수정하며 관계, 분류, 날짜와 버전을 검증한다', async (t) => {
  const { call, store, events } = await setup(t);
  const other = await setup(t);
  const graph = () => profileGraph(store.path);
  const project = { name: '결제 프로젝트', categoryId: 'projects' };
  const period = { start: '2024-02-29', end: '', ongoing: true };
  const skill = await call('save_portfolio_item', { categoryId: 'skills', name: 'TypeScript' });
  const item = await call('save_portfolio_item', {
    ...project,
    period,
    detail: '첫 원문',
    appendComment: '개인 메모',
    links: [{ to: skill.id, label: '사용' }],
  });
  assert.doesNotMatch(JSON.stringify(item), /개인 메모|첫 원문/);
  const patch = { ...project, id: item.id, expectedRevision: item.revision };
  const changed = await call('save_portfolio_item', { ...patch, detail: '수정 내용', appendComment: '확인 예정' });
  assert.notEqual(changed.revision, item.revision);
  const snapshot = graph();
  const saved = snapshot.items.find((i) => i.id === item.id)!;
  assert.deepEqual(saved.period, period);
  assert.equal(saved.comment, '개인 메모\n확인 예정');
  assert.equal(saved.originalDetail, '첫 원문');
  assert.equal(saved.detail, '수정 내용');
  assert.equal(portfolioRevision({ ...saved, comment: '', originalDetail: '변경' }, snapshot.links), changed.revision);
  assert.notEqual(portfolioRevision(saved, []), changed.revision);
  assert.equal(snapshot.links.length, 1);
  await other.call('save_portfolio_item', { ...patch, expectedRevision: changed.revision }, true);
  await other.call('save_portfolio_item', { ...project, links: [{ to: item.id, label: '연결' }] }, true);
  await call('save_portfolio_item', patch, true);
  await call('save_portfolio_item', { ...project, name: '결제  프로젝트' }, true);
  for (const bad of [
    { comment: '교체' },
    { detail: null },
    { categoryId: 'missing' },
    { period: { ...period, start: '2025-02-29' } },
    { links: [{ to: item.id, label: '자기 자신' }] },
  ]) {
    await call('save_portfolio_item', { ...patch, expectedRevision: changed.revision, ...bad }, true);
  }
  assert.deepEqual(graph(), snapshot);
  assert.deepEqual(events, ['career.updated', 'career.updated', 'career.updated']);
});

test('경력 메모는 원문이 같아도 과거 설명을 보존하고 같은 항목, 관계를 중복 생성하지 않는다', async (t) => {
  const { store, call } = await setup(t);
  const draft = {
    text: '결제 서비스 배포 경험',
    items: [
      { kind: 'projects', name: '결제', detail: '배포' },
      { kind: 'skills', name: 'Go', detail: '서비스 개발' },
    ],
    links: [{ from: 0, to: 1, label: '사용 기술' }],
  };
  const { itemIds } = await call('add_career_memo', draft);
  assert.equal(itemIds.length, 2);
  await call('add_career_memo', draft);
  await call('add_career_memo', { ...draft, items: [{ ...draft.items[0], detail: '서비스 개발' }, draft.items[1]] });
  await call('add_career_memo', { ...draft, links: [{ from: 0, to: 2, label: '사용' }] }, true);
  await call('add_career_memo', { ...draft, items: [draft.items[0], draft.items[0]] }, true);
  await call('add_career_memo', { ...draft, items: [{ ...draft.items[0], kind: 'none' }, draft.items[1]] }, true);
  const graph = profileGraph(store.path);
  assert.equal(graph.items.length, 2);
  assert.deepEqual(graph.links, [{ from: itemIds[0], to: itemIds[1], label: '사용 기술' }]);
  assert.deepEqual(new Set(graph.items.find((i) => i.id === itemIds[0])?.detail.split('\n')), new Set(['배포', '서비스 개발']));
});
