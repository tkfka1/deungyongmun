import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { collectItems, validateResume, type Resume } from '../../shared/resume.js';
import { sampleResume } from '../../shared/sample.js';
import { AiNotConfiguredError, type AiService, type CompletionRequest } from '../ai/types.js';
import { createApp } from '../app.js';
import { Store } from '../db.js';
import { coerceResume, extractJsonObject, reassignIds } from './importer.js';
import { profileModule } from './index.js';

const dirs: string[] = [];
// Windows는 열려 있는 SQLite 파일을 지우지 못한다. 임시 폴더라 남아도 괜찮으니 거기서만 넘어간다.
after(() =>
  dirs.forEach((d) => {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch (err) {
      if (process.platform !== 'win32') throw err;
    }
  }),
);

const fakePdf = { render: async () => Buffer.from('%PDF-fake') };

function setup(ai: AiService = { complete: async () => ({ text: '', providerId: 'fake', model: null }) }) {
  const dataDir = mkdtempSync(join(tmpdir(), 'dym-profile-'));
  dirs.push(dataDir);
  const store = Store.open(dataDir);
  store.seedIfEmpty();
  const app = createApp({ config: { host: '127.0.0.1', account: null, dataDir }, store, pdf: fakePdf, ai, features: [profileModule] });
  const host = '127.0.0.1:4747';
  const req = (path: string, init: RequestInit = {}) => app.request(`http://${host}${path}`, { ...init, headers: { host, ...init.headers } });
  const post = (path: string, body: unknown) => req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { store, req, post, id: store.listResumes()[0]!.id };
}

function allIds(r: Resume): string[] {
  return r.sections.flatMap((s) => [s.id, ...s.entries.flatMap((e) => [e.id, ...(e.text ? [e.text.id] : []), ...e.bullets.map((b) => b.id)])]);
}

describe('importer', () => {
  test('reassignIds gives fresh unique ids and keeps text', () => {
    const dup = structuredClone(sampleResume);
    for (const s of dup.sections) {
      s.id = 'x';
      for (const e of s.entries) {
        e.id = 'x';
        e.bullets.forEach((b) => (b.id = 'x'));
        if (e.text) e.text.id = 'x';
      }
    }
    const out = reassignIds(dup);
    const ids = allIds(out);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(!ids.includes('x'));
    assert.ok(ids.every((id) => /^[seb]-[0-9a-f]{10}$/.test(id)));
    assert.equal(validateResume(out), null);
    assert.deepEqual(
      [...collectItems(out).values()].map((b) => b.text),
      [...collectItems(sampleResume).values()].map((b) => b.text),
    );
    assert.equal(dup.sections[0]!.id, 'x', 'input is not mutated');
  });

  test('extractJsonObject handles fenced, bare and chatty replies', () => {
    assert.deepEqual(extractJsonObject('```json\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(extractJsonObject('```\n{"a":2}\n```'), { a: 2 });
    assert.deepEqual(extractJsonObject('{"a":3}'), { a: 3 });
    assert.deepEqual(extractJsonObject('결과입니다:\n{"a":{"b":"중괄호 } 포함"}}\n감사합니다.'), { a: { b: '중괄호 } 포함' } });
    assert.deepEqual(extractJsonObject('설명 {잘못된} 다음 {"ok":true}'), { ok: true });
    assert.equal(extractJsonObject('JSON 없음'), null);
    assert.equal(extractJsonObject('[1,2]'), null);
  });

  test('coerceResume tolerates loose model output', () => {
    const r = coerceResume({
      version: '1',
      basics: { name: '홍길동', email: '', links: null },
      sections: [{ kind: 'weird', title: '경력', entries: [{ title: 'A사', period: 2022.03, bullets: ['개발', { text: '운영' }, '', 3] }] }],
    })!;
    assert.equal(r.version, 1);
    assert.equal(r.basics.email, undefined);
    assert.deepEqual(r.basics.links, []);
    assert.equal(r.sections[0]!.kind, 'custom');
    assert.equal(r.sections[0]!.entries[0]!.period, '2022.03');
    assert.deepEqual(
      r.sections[0]!.entries[0]!.bullets.map((b) => b.text),
      ['개발', '운영', '3'],
    );
    assert.equal(coerceResume('nope'), null);
    assert.equal(coerceResume({ foo: 1 }), null);
  });
});

describe('editor routes', () => {
  test('create empty, create with data, invalid data', async () => {
    const { post, store } = setup();
    const a = await post('/api/editor/resumes', { title: '  새 이력서 ' });
    assert.equal(a.status, 201);
    const rec = await a.json();
    assert.equal(rec.title, '새 이력서');
    assert.equal(validateResume(rec.data), null);
    assert.deepEqual(rec.data.sections, []);
    const b = await post('/api/editor/resumes', { title: '예시', data: sampleResume });
    assert.equal(b.status, 201);
    assert.deepEqual((await b.json()).data, sampleResume);
    assert.equal((await post('/api/editor/resumes', { title: '' })).status, 400);
    assert.equal((await post('/api/editor/resumes', { title: 'x', data: { version: 2 } })).status, 400);
    assert.equal(store.listResumes().length, 3);
  });

  test('duplicate copies data with default or given title', async () => {
    const { post, store, id } = setup();
    const res = await post(`/api/editor/resumes/${id}/duplicate`, {});
    assert.equal(res.status, 201);
    const copy = await res.json();
    assert.notEqual(copy.id, id);
    assert.equal(copy.title, '예시 이력서 (가상 인물) (복사본)');
    assert.deepEqual(store.getResume(copy.id)!.data, store.getResume(id)!.data);
    const named = await (await post(`/api/editor/resumes/${id}/duplicate`, { title: '토스용' })).json();
    assert.equal(named.title, '토스용');
    assert.equal((await post('/api/editor/resumes/nope/duplicate', {})).status, 404);
  });

  test('delete removes resume and its annotations', async () => {
    const { req, store, id } = setup();
    store.upsertAnnotation(id, 'b-paynote-1', '메모');
    const res = await req(`/api/editor/resumes/${id}`, { method: 'DELETE' });
    assert.equal(res.status, 204);
    assert.equal(store.getResume(id), null);
    assert.equal(store.listAnnotations(id).length, 0);
    const n = store.db.prepare('SELECT COUNT(*) AS n FROM annotations').get() as { n: number };
    assert.equal(n.n, 0);
    assert.equal((await req(`/api/editor/resumes/${id}`, { method: 'DELETE' })).status, 404);
  });

  test('export downloads resume json', async () => {
    const { req, id } = setup();
    const res = await req(`/api/editor/resumes/${id}/export`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type')!, /application\/json/);
    assert.match(res.headers.get('content-disposition')!, /attachment;.*filename\*=UTF-8''/);
    assert.deepEqual(await res.json(), sampleResume);
    assert.equal((await req('/api/editor/resumes/nope/export')).status, 404);
  });

  test('import/json re-ids and validates', async () => {
    const { post } = setup();
    const res = await post('/api/editor/import/json', { data: sampleResume });
    assert.equal(res.status, 200);
    const { data } = await res.json();
    assert.equal(validateResume(data), null);
    assert.ok(!allIds(data).some((x) => allIds(sampleResume).includes(x)));
    assert.equal((await post('/api/editor/import/json', { data: { hello: 1 } })).status, 400);
    assert.equal((await post('/api/editor/import/json', {})).status, 400);
  });

  test('import/text sends prompt to ai and returns re-id resume', async () => {
    let seen: CompletionRequest | null = null;
    const reply = [
      '네, 변환했습니다.',
      '```json',
      JSON.stringify({
        version: 1,
        basics: { name: '이가상', headline: '프론트엔드 개발자', links: ['github.com/ga'] },
        sections: [
          {
            id: 'same',
            kind: 'experience',
            title: '경력',
            entries: [
              {
                id: 'same',
                title: '가상회사',
                period: '2022.03 – 현재',
                bullets: [
                  { id: 'same', text: 'React 개발' },
                  { id: 'same', text: '운영' },
                ],
              },
            ],
          },
        ],
      }),
      '```',
    ].join('\n');
    const { post } = setup({
      complete: async (r) => {
        seen = r;
        return { text: reply, providerId: 'fake', model: null };
      },
    });
    const res = await post('/api/editor/import/text', { text: '이가상\n프론트엔드 개발자' });
    assert.equal(res.status, 200);
    const { data } = (await res.json()) as { data: Resume };
    assert.equal(validateResume(data), null);
    assert.equal(data.basics.name, '이가상');
    assert.equal(data.sections[0]!.entries[0]!.period, '2022.03 – 현재');
    const ids = allIds(data);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(!ids.includes('same'));
    assert.ok(seen);
    const req = seen as CompletionRequest;
    assert.match(req.system!, /지어내지/);
    assert.match(req.prompt, /이가상/);
  });

  test('import/text errors', async () => {
    const notConfigured = setup({
      complete: async () => {
        throw new AiNotConfiguredError();
      },
    });
    const r409 = await notConfigured.post('/api/editor/import/text', { text: '이력서' });
    assert.equal(r409.status, 409);
    assert.equal((await r409.json()).error, new AiNotConfiguredError().message);
    assert.equal((await notConfigured.post('/api/editor/import/text', { text: '  ' })).status, 400);

    const junk = setup({ complete: async () => ({ text: '죄송합니다, 못 하겠습니다.', providerId: 'fake', model: null }) });
    const r502 = await junk.post('/api/editor/import/text', { text: '이력서' });
    assert.equal(r502.status, 502);
    assert.match((await r502.json()).error, /JSON/);
  });
});
