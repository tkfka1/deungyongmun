import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Store } from '../db.js';
import { JobsRepo, migrateJobs } from './repo.js';
import { registerSaraminTool } from './saramin.js';
import type { FetchLike } from './wanted.js';

const fakeKey = 'fake-test-key+/=';
const tool = 'search_saramin_jobs';
const posting = {
  id: '100',
  active: 1,
  company: { detail: { name: '가상상점' } },
  position: {
    title: '서비스 개발자',
    location: { name: '서울 > 강남구' },
    'experience-level': { name: '경력 3~5년' },
    'job-type': { name: '정규직' },
  },
  'posting-timestamp': '1735689600',
  'close-type': { code: '1', name: '접수마감일' },
  'expiration-timestamp': Date.parse('2099-01-01T18:00:00Z') / 1000,
};

async function setup(t: TestContext, fetch: FetchLike, key = fakeKey) {
  const dataDir = mkdtempSync(join(tmpdir(), 'dym-saramin-'));
  const store = Store.open(dataDir);
  migrateJobs(store.db);
  const jobs = new JobsRepo(store.db);
  const server = new McpServer({ name: 'dym', version: '1' });
  registerSaraminTool(server, { jobs, fetch }, key);
  const client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  await server.connect(a);
  await client.connect(b);
  const search = async (args: Record<string, unknown> = {}, error = false) => {
    const result = await client.callTool({ name: tool, arguments: { keyword: '개발', ...args } });
    const text = (result.content as { text: string }[])[0].text;
    assert.ok(!text.includes(fakeKey) && !text.includes(encodeURIComponent(fakeKey)) && !text.includes('access-key='));
    assert.equal(Boolean(result.isError), error);
    return error ? text : JSON.parse(text);
  };
  return { client, jobs, search };
}

test('서버 키가 있을 때만 사람인 검색을 허용하고 클라이언트에는 키와 주소를 받지 않는다', async (t) => {
  let count = 0;
  const fetch: FetchLike = async () => {
    count++;
    return Response.json({ jobs: { total: 0, job: [] } });
  };
  const disabled = await setup(t, fetch, '  ');
  assert.equal(disabled.client.getServerCapabilities()?.tools, undefined);
  const { client, search } = await setup(t, fetch);
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((x) => x.name),
    [tool],
  );
  assert.ok(tools[0].annotations?.readOnlyHint && tools[0].annotations.openWorldHint);
  assert.ok(!JSON.stringify(tools).includes(fakeKey));
  for (const args of [{ url: 'https://example.com' }, { accessKey: 'other' }, { profileId: 'other' }, { keyword: ' ' }, { limit: 21 }, { page: -1 }])
    await search(args, true);
  assert.equal(count, 0);
});

test('검색 한 번에 지정한 쪽만 읽고 마감, 중복, 현재 프로필에 저장된 공고를 제외한다', async (t) => {
  const requests: URL[] = [];
  const fetch: FetchLike = async (url, init) => {
    requests.push(new URL(url));
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.method, 'GET');
    assert.ok(init.signal);
    assert.equal(new Headers(init.headers).get('accept'), 'application/json');
    return Response.json({
      jobs: {
        total: '70',
        job: [
          { ...posting, url },
          posting,
          { ...posting, id: 'bad' },
          { ...posting, id: '102', active: 0 },
          { ...posting, id: '103', 'expiration-timestamp': '1262304000' },
          { ...posting, id: '104', 'close-type': { code: 3, name: '상시' } },
          { ...posting, id: '105' },
        ],
      },
    });
  };
  const { jobs, search } = await setup(t, fetch);
  const saved = jobs.insert({
    source: 'manual',
    sourceId: null,
    title: '이전 제목',
    company: '예시',
    description: '본문',
    location: null,
    experience: null,
    fitScore: null,
    url: 'http://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=105&utm_source=test',
  });
  assert.equal(saved.kind, 'added');
  const keyword = '서울&count=200';
  const result = await search({ keyword, postedWithinDays: 7, page: 1, limit: 8 });
  assert.equal(requests.length, 1);
  const [url] = requests;
  assert.equal(url.origin + url.pathname, 'https://oapi.saramin.co.kr/job-search');
  assert.equal(url.searchParams.get('access-key'), fakeKey);
  assert.equal(url.searchParams.get('keywords'), keyword);
  assert.equal(url.searchParams.get('start'), '1');
  assert.equal(url.searchParams.get('count'), '8');
  assert.equal(url.searchParams.get('sr'), 'directhire');
  assert.equal(url.searchParams.get('sort'), 'pd');
  assert.ok(Number(url.searchParams.get('published_min')) > 0);
  assert.match(result.attribution, /취업 사람인/);
  assert.equal(result.nextPage, 2);
  assert.equal(result.listings.length, 2);
  const [first, second] = result.listings;
  assert.deepEqual(first.posting, {
    company: '가상상점',
    title: '서비스 개발자',
    location: '서울 > 강남구',
    experience: '경력 3~5년',
    url: 'https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=100',
  });
  assert.equal(first.employmentType, '정규직');
  assert.equal(first.publishedAt, '2025-01-01T00:00:00.000Z');
  assert.equal(first.deadline, '2099-01-02');
  assert.equal(second.closingType, '상시');
  assert.equal(second.deadline, null);
  const included = await search({ includeSaved: true, directHireOnly: false });
  assert.equal(included.listings[2].savedJobId, saved.job.id);
  assert.ok(!requests[1].searchParams.has('sr'));
  assert.equal(requests[1].searchParams.get('start'), '0');
  assert.equal(jobs.all().length, 1);
  const other = await setup(t, fetch);
  assert.equal((await other.search()).listings.length, 3);
  assert.deepEqual(other.jobs.all(), []);
});

test('사람인 오류와 반사된 주소에서 키를 노출하지 않고 잘못된 응답과 큰 본문을 차단한다', async (t) => {
  const responses: FetchLike[] = [
    async (url) => {
      throw new Error(url);
    },
    async (url) => Response.json({ code: 4, message: url }),
    async (url) => Response.json({ code: 2, message: url }),
    async (url) => Response.json({ jobs: { total: '1', job: [{ ...posting, position: { title: url } }] } }),
    async (url) => Response.redirect(url),
    async (url) => new Response(url, { headers: { 'Content-Type': 'application/json' } }),
    async () => Response.json({ jobs: { total: 0 }, padding: 'x'.repeat(513 * 1024) }),
    async () => Response.json({ jobs: { total: 0 } }, { headers: { 'content-length': '999999' } }),
  ];
  let index = 0;
  const { search } = await setup(t, (url, init) => responses[index++](url, init));
  for (let i = 0; i < responses.length; i++) await search({}, true);
  assert.equal(index, responses.length);
});
