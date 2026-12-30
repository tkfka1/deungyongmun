import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { createApp } from '../app.js';
import { Store } from '../db.js';
import { CoverError, insertWithCover, saveJobCover } from './covers.js';
import { jobsModule } from './index.js';
import { JobsRepo } from './repo.js';

const job = { company: '테스트 상점', title: '개발자', description: '결제 시스템 운영' };
const sourceUrl = 'https://example.org/careers/1';

function setup(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'dym-job-cover-'));
  const store = Store.open(dataDir);
  t.after(() => {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const events: string[] = [];
  const host = '127.0.0.1:4747';
  const app = createApp({
    config: { host: '127.0.0.1', dataDir, account: null },
    store,
    pdf: { render: async () => Buffer.from('') },
    features: [jobsModule],
    publish: (event) => events.push(event),
  });
  const request = (path: string, method = 'GET', body?: unknown) =>
    app.request(`http://${host}/api/jobs${path}`, {
      method,
      headers: { host, 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  return { request, events, db: store.db, repo: new JobsRepo(store.db) };
}

function picture(width = 80, height = 30) {
  return sharp({ create: { width, height, channels: 3, background: 'navy' } });
}

async function input() {
  const data = (await picture().png().toBuffer()).toString('base64');
  return { data, mimeType: 'image/png', kind: 'company', sourceUrl };
}

test('공고를 등록하면 프로필 안에서만 이미지가 보이고 메타데이터와 촬영 방향을 정리한다', async (t) => {
  const { request, events, repo, db } = setup(t);
  const other = setup(t);
  const image = await picture(300, 1800).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const created = await request('', 'POST', { ...job, cover: { data: image.toString('base64'), mimeType: 'image/jpeg', kind: 'posting', sourceUrl } });
  assert.equal(created.status, 201);
  const { id, cover } = await created.json();
  assert.deepEqual(cover, { kind: 'posting', sourceUrl, revision: cover.revision });
  assert.ok(cover.revision);
  assert.deepEqual((await (await request('/')).json())[0].cover, cover);
  assert.deepEqual((await (await request(`/${id}`)).json()).cover, cover);
  assert.deepEqual(repo.get(id)?.cover, cover);
  const url = `/${id}/cover?revision=${cover.revision}`;
  assert.equal((await other.request(url)).status, 404);
  for (const [size, width] of [
    ['thumb', 640],
    ['wide', 1680],
    ['full', 1800],
  ] as const) {
    const res = await request(`${url}&size=${size}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/webp');
    assert.match(res.headers.get('cache-control') ?? '', /private, no-store/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
    const output = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
    assert.equal(output.format, 'webp');
    assert.equal(output.width, width);
    assert.equal(output.exif, undefined);
  }
  assert.equal((await request(`${url}&size=unavailable`)).status, 400);
  assert.equal((await request('', 'POST', { ...job, cover: await input() })).status, 409);
  assert.deepEqual(repo.get(id)?.cover, cover);
  assert.equal((await request(`/${id}`, 'DELETE')).status, 204);
  assert.equal((await request(url)).status, 404);
  assert.deepEqual(db.prepare('SELECT job_id FROM job_covers').all(), []);
  assert.deepEqual(events, ['job.created', 'job.deleted']);
});

test('공고 이미지가 바뀐 경우 다른 창에서 수정, 조회 또는 삭제할 수 없다', async (t) => {
  const { request, events, repo } = setup(t);
  const payload = await input();
  const { id } = await (await request('', 'POST', job)).json();
  const path = `/${id}/cover`;
  assert.equal((await request(path)).status, 404);
  const initial = await request(path, 'PUT', payload);
  assert.equal(initial.status, 200);
  const first = await initial.json();
  assert.deepEqual(first, repo.get(id)?.cover);
  assert.ok(first);
  assert.equal((await request(path, 'PUT', payload)).status, 409);
  const newPhoto = (await picture().webp().toBuffer()).toString('base64');
  const update = { data: newPhoto, mimeType: 'image/webp', kind: 'posting', expectedRevision: first.revision };
  const replies = await Promise.all([request(path, 'PUT', update), request(path, 'PUT', update)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
  const last = await replies.find((r) => r.ok)!.json();
  assert.notEqual(last.revision, first.revision);
  assert.deepEqual(last, { revision: last.revision, kind: 'posting' });
  const stale = `${path}?revision=${first.revision}`;
  assert.equal((await request(stale)).status, 404);
  assert.equal((await request(stale, 'DELETE')).status, 409);
  assert.equal((await request(path, 'DELETE')).status, 400);
  assert.deepEqual(repo.get(id)?.cover, last);
  assert.equal((await request(`${path}?revision=${last.revision}`, 'DELETE')).status, 204);
  assert.equal((await request(path)).status, 404);
  assert.ok(!Object.hasOwn(repo.get(id)!, 'cover'));
  assert.deepEqual(events, ['job.created', 'job.updated', 'job.updated', 'job.updated']);
});

test('이미지를 처리하는 동안 회사가 바뀌면 자동으로 수집한 이미지를 저장하지 않는다', async (t) => {
  const { request, db, repo } = setup(t);
  const { id } = await (await request('', 'POST', job)).json();
  const payload = await input();
  const saving = saveJobCover(db, id, payload, () => repo.get(id)?.company === job.company);
  repo.update(id, { company: '새 회사' });
  await assert.rejects(saving, (err) => err instanceof CoverError && err.status === 409);
  assert.equal(repo.get(id)?.cover, undefined);
  const cover = await saveJobCover(db, id, payload, () => repo.get(id)?.company === '새 회사');
  assert.deepEqual(repo.get(id)?.cover, cover);
});

test('이미지 검증 실패 또는 이미지 저장 실패 시 공고를 남기지 않고 원본을 보호한다', async (t) => {
  const { request, events, db, repo } = setup(t);
  const valid = await input();
  const tooLarge = Buffer.from(valid.data, 'base64');
  tooLarge.writeUInt32BE(8000, 16);
  tooLarge.writeUInt32BE(8000, 20);
  tooLarge.writeUInt32BE(crc32(tooLarge.subarray(12, 29)), 29);
  const bad = [
    { data: tooLarge.toString('base64') },
    { data: 'Z'.repeat(900004) },
    { data: valid.data.slice(0, 40) },
    { data: `${valid.data}!` },
    { data: Buffer.from('<svg>not allowed</svg>').toString('base64') },
    { mimeType: 'image/webp' },
    { kind: 'avatar' },
    { sourceUrl: 'https://user:pass@example.org/' },
    { sourceUrl: 'javascript:void(0)' },
    { sourceUrl: 'http://example.org' },
    { profile: 'other' },
  ];
  for (const values of bad) {
    const result = await request('', 'POST', { ...job, cover: { ...valid, ...values } });
    assert.equal(result.status, 400);
  }
  assert.equal((await request('/unknown/cover', 'PUT', valid)).status, 404);
  db.exec("CREATE TRIGGER reject_cover BEFORE INSERT ON job_covers BEGIN SELECT RAISE(ABORT,'internal error'); END");
  await assert.rejects(
    insertWithCover(db, repo, { ...job, source: 'manual', sourceId: null, fitScore: null, url: null, location: null, experience: null }, valid),
  );
  assert.deepEqual(repo.all(), []);
  assert.deepEqual(events, []);
  db.exec('DROP TRIGGER reject_cover');
  const { id, cover } = await (await request('', 'POST', { ...job, cover: valid })).json();
  await assert.rejects(saveJobCover(db, id, { ...valid, expectedRevision: cover.revision, data: valid.data.slice(0, 40) }));
  assert.deepEqual(repo.get(id)?.cover, cover);
});

test('같은 프로필에서 회사명이 일치하는 공개 상태 공고만 최신 회사 이미지를 참조한다', async (t) => {
  const { request, repo, db } = setup(t);
  const other = setup(t);
  const photo = await input();
  const create = async (title: string, company = job.company, cover?: unknown) => {
    const result = await request('', 'POST', { ...job, title, company, cover });
    assert.equal(result.status, 201);
    return result.json();
  };
  const first = await create('첫 번째 공고', job.company, photo);
  const second = await create('두 번째 공고', job.company, photo);
  assert.ok(!second.companyCover);
  const third = await create('세 번째 공고');
  const latest = { jobId: second.id, ...second.cover };
  assert.deepEqual(third.companyCover, latest);
  assert.deepEqual((await (await request(`/${third.id}`)).json()).companyCover, latest);
  assert.deepEqual((await (await request('/')).json()).find((x: { id: string }) => x.id === third.id).companyCover, latest);
  assert.equal((await request(`/${third.id}/cover`)).status, 404);
  assert.equal((await request(`/${third.id}/cover?revision=${second.cover.revision}`, 'DELETE')).status, 404);
  assert.deepEqual(repo.get(second.id)?.cover, second.cover);
  assert.equal((await (await other.request('', 'POST', job)).json()).companyCover, undefined);
  const firstNew = await saveJobCover(db, first.id, { ...photo, expectedRevision: first.cover.revision });
  assert.deepEqual(repo.get(third.id)?.companyCover, { jobId: first.id, ...firstNew });
  repo.update(first.id, { status: 'hidden' });
  assert.deepEqual(repo.get(third.id)?.companyCover, latest);
  repo.update(third.id, { status: 'hidden' });
  assert.equal(repo.get(third.id)?.companyCover, undefined);
  repo.update(third.id, { status: 'saved', company: `  ${job.company}  ` });
  assert.deepEqual(repo.get(third.id)?.companyCover, latest);
  assert.equal((await create('이름 다름', job.company.replace(' ', ''))).companyCover, undefined);
  const direct = await saveJobCover(db, third.id, { ...photo, kind: 'posting' });
  assert.equal(repo.get(third.id)?.companyCover, undefined);
  assert.deepEqual(repo.get(third.id)?.cover, direct);
  repo.delete(second.id);
  assert.equal((await create('공고 캡처 제외')).companyCover, undefined);
  await create('미상 1', '회사 미상', photo);
  assert.equal((await create('미상 2', '회사 미상')).companyCover, undefined);
});
