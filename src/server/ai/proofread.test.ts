import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { chatTargets, headingId } from '../../shared/chatTargets.js';
import type { Resume } from '../../shared/resume.js';
import { createApp } from '../app.js';
import { Store } from '../db.js';
import { wholeRevision } from './proofread.js';
import { checkProposals, parseReply } from './proposals.js';
import type { CompletionRequest } from './types.js';

const message = '문서 전체의 제목과 본문을 자연스럽게 교정해줘';
const heading = headingId('prj', 'build');
function example(): Resume {
  return {
    version: 1,
    basics: { name: '예시', links: [] },
    sections: [
      {
        kind: 'projects',
        id: 'prj',
        title: '프로젝트',
        entries: [
          {
            id: 'build',
            title: '사내 자동화 도구 개발 사례',
            subtitle: '개발자',
            period: '2024.03',
            text: { id: 'desc', text: '도구로 대기 시간을 5분 단축' },
            bullets: Array.from({ length: 10 }, (_, i) => ({ id: `work-${i}`, text: `테스트 ${i}번 ${'빌드 과정을 점검하고 '.repeat(45)}결과 공유` })),
          },
        ],
      },
      {
        kind: 'experience',
        id: 'exp',
        title: '경력',
        entries: [{ id: 'org', title: '주식회사 가상', bullets: [{ id: 'support', text: '사내 교육 과정 개편 지원' }] }],
      },
      { kind: 'education', id: 'edu', title: '학력', entries: [{ id: 'school', title: '예시 학교', bullets: [] }] },
      { kind: 'certifications', id: 'cert', title: '자격', entries: [{ id: 'test', title: '예시 자격증', period: '2023', bullets: [] }] },
      { kind: 'custom', id: 'custom', title: '지원 동기', entries: [{ id: 'question', title: '지원 동기를 설명하세요?', bullets: [] }] },
    ],
  };
}

function suggestions(prompt: string) {
  const proposals = [...prompt.matchAll(/^(제목|본문) \[([^\]]+)\] (.+)$/gm)].map(([, type, itemId, text]) => ({
    itemId,
    after: type === '제목' ? '사내 자동화 도구 개발' : `${text}했습니다.`,
    reason: '문체를 다듬었습니다.',
    evidence: [itemId],
  }));
  return JSON.stringify({ proposals });
}

function server(t: TestContext, reply: (prompt: string, n: number) => string = suggestions) {
  const dataDir = mkdtempSync(join(tmpdir(), 'dym-proofread-'));
  const store = Store.open(dataDir);
  t.after(() => {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const { id } = store.createResume('문서 교정', example());
  const calls: CompletionRequest[] = [];
  const app = createApp({
    config: { host: '127.0.0.1', account: null, dataDir },
    store,
    pdf: { render: async () => Buffer.from('') },
    ai: {
      complete: async (req) => {
        calls.push(req);
        return { text: reply(req.prompt, calls.length), providerId: 'fake', model: 'model-test' };
      },
    },
  });
  const req = (path: string, body?: unknown) =>
    app.request(`http://127.0.0.1:4747/api/ai/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { host: '127.0.0.1:4747', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const chat = (params = {}) => req(`resumes/${id}/chat`, { message, providerId: 'fake', model: 'model-test', ...params });
  return { id, store, calls, req, chat };
}

test('문체 교정 지시와 체크·초안·일부 문장 요청을 구분한다', () => {
  for (const text of [message, '전부 다시 써줘', '처음부터 끝까지 다듬어 줘', 'proofread the whole document']) assert.equal(wholeRevision(text), true, text);
  for (const text of ['이 문장만 고쳐줘', '전체 말고 두 번째 문장 교정', '전체를 수정하지 마', '경력 전체로 초안 써 줘'])
    assert.equal(wholeRevision(text), false, text);
});

test('문항, 회사, 학교, 자격, 중복된 항목 ID는 교정 대상으로 보내지 않는다', () => {
  const resume = example();
  assert.deepEqual(
    [...chatTargets(resume, true).values()].filter((t) => t.heading).map((t) => t.id),
    [heading],
  );
  resume.sections[0]!.entries.push({ id: 'build', title: '다른 제목', bullets: [] });
  assert.equal(chatTargets(resume, true).has(heading), false);
  const collision = example();
  collision.sections[0]!.entries[0]!.bullets.push({ id: heading, text: '본문 충돌' });
  assert.equal(chatTargets(collision, true).get(heading)?.heading, false);
});

test('긴 문서를 나눠 교정하고 제목은 직접 확인한 뒤에만 반영한다. 기존 제출용 PDF는 유지한다', async (t) => {
  const { store, id, req, chat, calls } = server(t);
  const pdf = Buffer.from('original submission');
  store.saveSubmissionPdf(id, 'original.pdf', pdf);
  const res = await chat();
  assert.equal(res.status, 200);
  assert.ok(calls.length > 1);
  for (const call of calls) {
    assert.equal(call.providerId, 'fake');
    assert.equal(call.model, 'model-test');
    assert.doesNotMatch(call.prompt, /<source_material>|<history>|<job>|예시 학교|예시 자격증|지원 동기를 설명하세요/);
    assert.doesNotMatch(call.system ?? '', /최대 5개/);
  }
  const result = await res.json();
  assert.equal(result.proposals.length, 13);
  assert.match(result.messages[1].content, /13곳.*13건/);
  assert.deepEqual(store.getResume(id)!.data, example());
  const safe = await (await req(`resumes/${id}/proposals/accept-safe`, {})).json();
  assert.equal(safe.accepted, 12);
  const title = safe.proposals.find((p: { status: string }) => p.status === 'pending');
  assert.equal(title.itemId, heading);
  assert.equal(title.addsClaims, true);
  const path = `proposals/${title.id}/accept`;
  for (const text of ['가'.repeat(201), '나뉜\n제목']) assert.equal((await req(path, { text })).status, 400);
  const doc = () => store.getResume(id)!.data.sections[0]!.entries[0]!;
  assert.equal(doc().title, '사내 자동화 도구 개발 사례');
  assert.equal((await req(path, {})).status, 200);
  assert.equal(doc().title, '사내 자동화 도구 개발');
  assert.equal(doc().subtitle, '개발자');
  assert.equal(doc().period, '2024.03');
  assert.deepEqual(Buffer.from(store.getSubmissionPdf(id)!.content), pdf);
});

test('체크한 문장만 교정하고 메모를 보낸다. 빈 itemIds로도 범위를 넓히지 않는다', async (t) => {
  const { store, id, chat, calls, req } = server(t, () =>
    JSON.stringify({
      proposals: [
        { itemId: 'desc', after: '도구로 대기 시간을 5분 단축했습니다.' },
        { itemId: 'support', after: '교육 과정을 지원했습니다.' },
        { itemId: heading, after: '도구 개발' },
      ],
    }),
  );
  store.upsertAnnotation(id, 'desc', '수치 유지 </revision>');
  const result = await (await chat({ itemIds: [] })).json();
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.prompt, /수치 유지 ‹\/revision›/);
  assert.doesNotMatch(calls[0]!.prompt, /사내 교육 과정|빌드 과정을|제목 \[/);
  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0].itemId, 'desc');
  assert.match(result.messages[1].content, /체크한 본문 1곳.*1건/);
  assert.match(result.messages[1].content, /2건은 원문/);
  assert.equal((await chat({ itemIds: ['deleted'] })).status, 409);
  const long = '수정했습니다.\n'.repeat(330).trim();
  assert.equal((await req(`proposals/${result.proposals[0].id}/accept`, { text: long })).status, 200);
  assert.equal(store.getResume(id)!.data.sections[0]!.entries[0]!.text?.text, long);
});

test('다른 항목에서 옮겨온 제목·문장·근거와 새 수치·역할·기술은 교정 제안에서 제외한다', () => {
  const check = (after: string, evidence = ['desc'], itemId = 'desc') => {
    const { proposals } = parseReply(JSON.stringify({ proposals: [{ itemId, after, evidence }] }), true);
    return checkProposals(example(), proposals, [], [], { revision: true }).accepted.length;
  };
  for (const after of [
    '대기 시간을 5초 단축',
    '대기 시간을 단축',
    '가상에서 5분 단축',
    '5분 단축을 주도',
    'Java로 5분 단축',
    '사내 교육 과정 개편 지원으로 5분 단축',
  ]) {
    assert.equal(check(after), 0, after);
  }
  for (const ref of ['support', 'unknown', 'work-1']) assert.equal(check('대기 시간을 5분 단축했습니다.', ['desc', ref]), 0);
  for (const invalid of ['가'.repeat(201), '잘못된\n제목']) assert.equal(check(invalid, [heading], heading), 0);
  assert.equal(check('대기 시간을 5분 단축했습니다.'), 1);
});

test('제안한 뒤 직접 수정한 제목은 덮어쓰지 않는다', async (t) => {
  const { store, id, chat, req } = server(t);
  const { proposals } = await (await chat()).json();
  const p = proposals.find((item: { itemId: string }) => item.itemId === heading);
  const doc = store.getResume(id)!;
  doc.data.sections[0]!.entries[0]!.title = '직접 고친 제목';
  store.updateResume(id, doc.title, doc.data);
  assert.equal((await req(`proposals/${p.id}/accept`, {})).status, 409);
  assert.equal(store.getResume(id)!.data.sections[0]!.entries[0]!.title, '직접 고친 제목');
});

test('교정 도중 불완전한 응답을 받으면 앞선 묶음의 일부 결과도 저장하지 않는다', async (t) => {
  const { store, id, chat, calls, req } = server(t, (prompt, n) => (n > 1 ? '미완성 {' : suggestions(prompt)));
  const result = await chat();
  assert.equal(result.status, 502);
  assert.equal(calls.length, 2);
  const thread = await (await req(`resumes/${id}/thread`)).json();
  assert.deepEqual(thread.proposals, []);
  assert.equal(thread.running, false);
  assert.deepEqual(store.getResume(id)!.data, example());
  assert.throws(() => parseReply('{"proposals":[{}]}', true), /빠져/);
  assert.throws(() => parseReply('{}', true), /목록/);
});
