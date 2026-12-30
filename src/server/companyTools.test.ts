import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerCompanyTools } from './companyTools.js';
import { Store } from './db.js';
import { readBoardJson } from './jobs/companyBoards.js';
import { JobsRepo, migrateJobs } from './jobs/repo.js';
import type { FetchLike } from './jobs/wanted.js';

async function setup(t: TestContext, fetch: FetchLike) {
  const store = new Store(':memory:');
  migrateJobs(store.db);
  const jobs = new JobsRepo(store.db);
  const server = new McpServer({ name: 'dym', version: '1' });
  const client = new Client({ name: 'agent', version: '1' });
  registerCompanyTools(server, { jobs, fetch });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
    store.close();
  });
  await server.connect(a);
  await client.connect(b);
  return {
    jobs,
    async call(input: Record<string, unknown> = {}, error = false) {
      const result = await client.callTool({ name: 'search_company_jobs', arguments: { provider: 'ashby', board: 'example', ...input } });
      const data = (result.content as { text: string }[])[0].text;
      assert.equal(!!result.isError, error, data.slice(0, 120));
      return error ? data : JSON.parse(data);
    },
  };
}

const listing = {
  id: 'one',
  isListed: true,
  title: 'SRE',
  location: 'Tokyo',
  secondaryLocations: [{ location: '서울' }],
  descriptionPlain: 'Kubernetes 운영 경험',
  publishedAt: '2025-04-05T12:00:00Z',
};

test('Ashby의 공개 공고만 최신순으로 조회하고 현재 프로필의 중복을 걸러낸다', async (t) => {
  const fetch: FetchLike = async (url, init) => {
    assert.equal(url, 'https://api.ashbyhq.com/posting-api/job-board/example');
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.ok(init.signal);
    return Response.json({
      jobs: [
        { ...listing, id: undefined, jobUrl: 'https://jobs.ashbyhq.com/example/one?utm_source=board' },
        listing,
        { ...listing, id: 'hidden', isListed: false },
        { ...listing, id: 'old', descriptionPlain: '지원 마감일 2020-01-01' },
        { ...listing, id: 'title', title: '영업' },
        { ...listing, id: 'place', secondaryLocations: [] },
        { ...listing, id: 'newer', publishedAt: '2025-04-06T12:00:00Z' },
      ],
    });
  };
  const { jobs, call } = await setup(t, fetch);
  const other = await setup(t, fetch);
  const term = { keyword: 'DevOps, sre', location: 'Seoul,서울' };
  const first = await call({ ...term, limit: 1 });
  assert.equal(first.listings[0].postingId, 'newer');
  assert.equal(first.nextOffset, 1);
  const last = await call({ ...term, offset: first.nextOffset });
  assert.equal(last.nextOffset, null);
  assert.equal(last.listings.length, 1);
  assert.deepEqual(last.listings[0].posting, {
    url: 'https://jobs.ashbyhq.com/example/one',
    title: 'SRE',
    company: 'example',
    description: listing.descriptionPlain,
    location: 'Tokyo · 서울',
  });
  assert.equal(last.listings[0].companyFromBoard, true);
  assert.equal(jobs.all().length, 0);
  jobs.insert({
    ...last.listings[0].posting,
    url: `${last.listings[0].posting.url}?utm_source=board`,
    fitScore: null,
    source: 'manual',
    sourceId: null,
    experience: null,
  });
  const check = { ...term, postingId: 'one' };
  assert.equal((await call(check)).listings.length, 0);
  assert.equal((await call({ ...check, includeSaved: true })).listings[0].savedJobId, jobs.all()[0].id);
  assert.equal((await other.call(check)).listings.length, 1);
  assert.equal(other.jobs.all().length, 0);
});

test('Greenhouse는 요청한 쪽의 공개 공고만 공식 API로 다시 읽고 원문을 복원한다', async (t) => {
  const urls: string[] = [];
  const item = {
    id: 24,
    internal_job_id: 13,
    title: 'SRE',
    company_name: '테스트',
    location: { name: '서울' },
    absolute_url: 'https://example.com/careers?gh_jid=24',
    updated_at: '2025-01-05T10:00:00Z',
  };
  const { call, jobs } = await setup(t, async (url) => {
    urls.push(url);
    return Response.json(
      url.endsWith('/jobs')
        ? {
            jobs: [
              { ...item, id: 38, internal_job_id: null },
              { ...item, id: 10, application_deadline: '2020-01-01T09:00:00Z' },
              { ...item, id: '../21' },
              item,
              { ...item, id: 26, absolute_url: undefined },
            ],
          }
        : { ...item, content: '&lt;h3&gt;필수 요건&lt;/h3&gt;&lt;ul&gt;&lt;li&gt;Linux &amp;amp; AWS&lt;/li&gt;&lt;/ul&gt;' },
    );
  });
  const result = await call({ provider: 'greenhouse', limit: 1 });
  const base = 'https://boards-api.greenhouse.io/v1/boards/example/jobs';
  assert.deepEqual(urls, [base, `${base}/24`]);
  assert.equal(result.nextOffset, 1);
  const job = result.listings[0];
  assert.equal(job.posting.company, '테스트');
  assert.equal(job.companyFromBoard, false);
  assert.equal(job.publishedAt, null);
  assert.equal(job.updatedAt, '2025-01-05T10:00:00.000Z');
  assert.equal(job.posting.url, 'https://job-boards.greenhouse.io/example/jobs/24');
  assert.match(job.posting.description, /^필수 요건\s+Linux & AWS$/);
  jobs.insert({ ...job.posting, url: item.absolute_url, fitScore: null, source: 'manual', sourceId: null, experience: null });
  assert.equal((await call({ provider: 'greenhouse', postingId: '24' })).listings.length, 0);
  assert.deepEqual(urls, [base, `${base}/24`, base]);
});

test('Lever의 자격 요건과 추가 내용을 일반 텍스트로 제공하며 긴 본문은 잘림을 표시한다', async (t) => {
  const { call } = await setup(t, async (url) => {
    assert.equal(url, 'https://api.lever.co/v0/postings/example?mode=json');
    const posting = {
      id: 'a',
      text: '인프라',
      categories: { location: 'Seoul', allLocations: ['Seoul', 'Busan'] },
      createdAt: 1700000000000,
      descriptionPlain: '운영',
      lists: [{ text: '자격', content: '<li>배포</li><script>skip()</script>' }],
      additionalPlain: '복리후생',
    };
    return Response.json([posting, { ...posting, id: 'b', descriptionPlain: '설명'.repeat(25000) }]);
  });
  const first = await call({ provider: 'lever', location: 'Busan' });
  assert.equal(first.listings[0].posting.description, '운영\n자격\n배포\n복리후생');
  assert.equal(first.listings[0].posting.location, 'Seoul · Busan');
  assert.equal(first.listings[0].createdAt, '2023-11-14T22:13:20.000Z');
  assert.equal(first.nextOffset, 1);
  const next = await call({ provider: 'lever', offset: first.nextOffset });
  assert.equal(next.listings[0].descriptionTruncated, true);
  assert.equal(next.listings[0].posting.description.length, 40000);
  assert.equal(next.nextOffset, null);
});

test('채용 게시판은 고정된 경로만 사용하고 큰 응답, 리디렉션과 내부 오류를 차단한다', async (t) => {
  let requests = 0;
  const { call } = await setup(t, async () => {
    requests++;
    if (requests === 1) return Response.redirect('https://example.org/');
    if (requests === 2) return new Response('secret', { status: 403 });
    if (requests === 3) return Response.json({ jobs: [] }, { headers: { 'content-length': String(16 * 1024 * 1024) } });
    throw new Error('secret');
  });
  for (const invalid of [
    { board: '../other' },
    { board: 'https://example.com' },
    { board: 'example?x=y' },
    { board: 'x%2Fz' },
    { provider: 'other' },
    { url: 'https://example.org' },
    { profileId: 'other' },
    { limit: 6 },
    { postingId: 'x?y' },
  ]) {
    await call(invalid, true);
  }
  assert.equal(requests, 0);
  assert.match(await call({}, true), /302/);
  assert.match(await call({}, true), /403/);
  assert.match(await call({}, true), /크기/);
  assert.doesNotMatch(await call({}, true), /secret/);
  assert.equal(requests, 4);
  await assert.rejects(
    readBoardJson('https://example.org/', async () => Response.json({ data: 'full' }), new AbortController().signal, 5),
    /크기/,
  );
});
