import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import { createApp } from '../app.js';
import { Store } from '../db.js';
import { createJobsModule } from './index.js';
import { JobsRepo } from './repo.js';
import { normalizeWantedJob, WANTED_IMAGE_ROOT, type FetchLike } from './wanted.js';
import { attachWantedPhoto, rememberWantedPhotos } from './wantedCovers.js';

const path = '42/title_1080_790.png';
const origin = WANTED_IMAGE_ROOT + path;
const posting = { id: 121, position: '서버 개발자', company: { id: 42, name: '테스트 ABC' }, title_img: { origin } };
const listing = normalizeWantedJob(posting)!;
const image = () =>
  sharp({ create: { width: 200, height: 120, channels: 3, background: 'navy' } })
    .png()
    .toBuffer();
const asPhoto = (bytes: Uint8Array) => new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'image/png' } });

function setup(t: TestContext, fetch?: FetchLike) {
  const dataDir = mkdtempSync(join(tmpdir(), 'dym-wanted-'));
  const store = Store.open(dataDir);
  t.after(() => {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const app = createApp({
    config: { host: '127.0.0.1', dataDir, account: null },
    store,
    pdf: { render: async () => Buffer.from('') },
    features: [createJobsModule({ fetch })],
  });
  const jobs = new JobsRepo(store.db);
  const insert = (company = listing.company) => {
    const result = jobs.insert({ ...listing, company, description: '', source: 'wanted', fitScore: null });
    assert.equal(result.kind, 'added');
    return result.job.id;
  };
  const collect = async () => {
    const result = await app.request('http://127.0.0.1:4747/api/jobs/collect', {
      method: 'POST',
      headers: { host: '127.0.0.1:4747', 'content-type': 'application/json' },
      body: JSON.stringify({ keyword: '개발자' }),
    });
    assert.equal(result.status, 200);
    return result.json();
  };
  return { jobs, store, insert, collect };
}

test('원티드 공개 목록은 해당 회사의 고정 CDN 사진 경로만 허용한다', () => {
  assert.equal(listing.titlePhoto, path);
  for (const url of [
    'http://static.wanted.co.kr/images/company/42/a.png',
    'https://example.org/images/company/42/a.png',
    `${WANTED_IMAGE_ROOT}42/../a.jpg`,
    `${WANTED_IMAGE_ROOT}24/other_company.jpg`,
    `${origin}?tracking=true`,
    `${origin}#hash`,
    `${origin}\n`,
    `${WANTED_IMAGE_ROOT}42/%2e%2e.svg`,
    `${WANTED_IMAGE_ROOT}42/logo.svg`,
  ])
    assert.equal(normalizeWantedJob({ ...posting, title_img: { origin: url } })?.titlePhoto, undefined, url);
  assert.equal(normalizeWantedJob({ ...posting, title_img: { thumb: origin } })?.titlePhoto, path);
});

test('원티드 수집 시 신규 회사마다 한 장만 저장하고 누락, 오류, 중복은 공고 등록을 막지 않는다', async (t) => {
  const requests: { url: string; init: RequestInit }[] = [];
  const missing = { ...posting, id: 123, company: { name: '회사 B' }, title_img: null };
  const broken = { ...posting, id: 124, company: { name: '회사 C' }, title_img: { origin: `${WANTED_IMAGE_ROOT}66/broken.png` } };
  const { jobs, collect } = setup(t, async (url, init) => {
    if (url.startsWith('https://www.wanted.co.kr/api/v4/jobs?'))
      return Response.json({ data: [posting, { ...posting, id: 122, position: '인프라' }, missing, broken] });
    requests.push({ url, init });
    if (url !== origin) throw new Error('CDN unavailable');
    return asPhoto(await image());
  });
  assert.deepEqual(await collect(), { added: 4, skipped: 0, errors: [] });
  assert.deepEqual(await collect(), { added: 0, skipped: 4, errors: [] });
  assert.equal(requests.length, 2);
  for (const { init } of requests) {
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.equal(new Headers(init.headers).has('cookie'), false);
    assert.ok(init.signal);
  }
  const rows = jobs.list({ status: 'all' });
  const stored = rows.find((job) => job.cover);
  assert.equal(stored?.cover?.kind, 'company');
  assert.equal(stored?.cover?.sourceUrl, stored?.url);
  assert.equal(rows.filter((x) => x.cover).length, 1);
  assert.equal(rows.filter((x) => x.companyCover).length, 1);
  assert.equal(rows.find((x) => x.companyCover)?.companyCover?.jobId, stored?.id);
  assert.deepEqual(
    rows.filter((x) => x.company.startsWith('회사')).map((x) => x.cover || x.companyCover),
    [undefined, undefined],
  );
});

test('검색한 프로필, 원티드 번호와 회사가 모두 맞아야 하며 수정 중이거나 이미 올린 사진은 건드리지 않는다', async (t) => {
  const { store, jobs, insert } = setup(t);
  const second = setup(t);
  let calls = 0;
  const fetch: FetchLike = async () => {
    calls++;
    return asPhoto(await image());
  };
  const id = insert(' 테스트 abc ');
  rememberWantedPhotos(store, [listing]);
  assert.equal(await attachWantedPhoto(second.store, second.jobs, second.insert(), fetch), false);
  jobs.update(id, { company: '다른 회사' });
  assert.equal(await attachWantedPhoto(store, jobs, id, fetch), false);
  jobs.update(id, { company: '테스트 abc', url: 'https://www.wanted.co.kr/wd/99' });
  assert.equal(await attachWantedPhoto(store, jobs, id, fetch), false);
  jobs.update(id, { url: listing.url });
  assert.equal(calls, 0);
  assert.equal(
    await attachWantedPhoto(store, jobs, id, async () => {
      jobs.update(id, { company: '다른 회사' });
      return asPhoto(await image());
    }),
    false,
  );
  assert.equal(jobs.get(id)?.cover, undefined);
  jobs.update(id, { company: '테스트 abc' });
  assert.equal(await attachWantedPhoto(store, jobs, id, fetch), true);
  assert.equal(await attachWantedPhoto(store, jobs, id, fetch), false);
  assert.equal(calls, 1);
});

test('원티드 CDN의 잘못된 MIME, 크기 초과와 리디렉션을 무시하고 큰 유효 사진만 재압축한다', async (t) => {
  const { store, jobs, insert } = setup(t);
  const id = insert();
  rememberWantedPhotos(store, [listing]);
  for (const response of [
    new Response('x', { status: 302, headers: { Location: 'https://example.org/redirect' } }),
    new Response('x', { headers: { 'Content-Type': 'image/png' } }),
    new Response(new Uint8Array(await image()), { headers: { 'Content-Type': 'text/html' } }),
    asPhoto(new Uint8Array(2 * 1024 * 1024 + 1)),
  ])
    assert.equal(await attachWantedPhoto(store, jobs, id, async () => response), false);
  const large = await sharp(randomBytes(600 * 500 * 3), { raw: { width: 600, height: 500, channels: 3 } })
    .png()
    .toBuffer();
  assert.ok(large.length > 675000);
  assert.equal(await attachWantedPhoto(store, jobs, id, async () => asPhoto(large)), true);
  assert.ok(jobs.get(id)?.cover);
});
