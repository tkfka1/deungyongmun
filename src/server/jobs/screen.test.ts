import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { careerGraph, saveItem } from '../career/graph.js';
import { Store } from '../db.js';
import { JobsRepo, migrateJobs } from './repo.js';
import { registerScreenTool } from './screen.js';

const candidate = { company: '가상 상점', title: '개발자', url: 'https://example.org/posting/3', description: '필수 요건\nKotlin 개발\nRedis 운영' };

async function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'dym-screen-'));
  const store = Store.open(dir);
  migrateJobs(store.db);
  const jobs = new JobsRepo(store.db);
  const server = new McpServer({ name: 'dym', version: '1' });
  const client = new Client({ name: 'agent', version: '1' });
  registerScreenTool(server, { store, jobs });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await server.connect(a);
  await client.connect(b);
  const screen = async (input: Record<string, unknown>, error = false) => {
    const result = await client.callTool({ name: 'screen_job', arguments: input });
    assert.equal(Boolean(result.isError), error);
    if (!error) return JSON.parse((result.content as { text: string }[])[0].text);
  };
  return { store, jobs, client, screen };
}

test('후보 공고는 저장하지 않고 현재 프로필과 비교하며 비공개 메모와 원문은 반환하지 않는다', async (t) => {
  const { store, jobs, client, screen } = await setup(t);
  const [tool] = (await client.listTools()).tools;
  assert.equal(tool.name, 'screen_job');
  assert.equal(tool.annotations?.readOnlyHint, true);
  assert.equal(tool.annotations?.openWorldHint, false);
  store.db.exec('PRAGMA query_only = ON');
  assert.equal((await screen(candidate)).score, null);
  careerGraph(`${store.path}.career.lbug`, (c) => saveItem(c, undefined, { categoryId: 'skills', name: 'Kotlin', detail: '예시 프로젝트', comment: 'Redis' }));
  const result = await screen({ ...candidate, description: `${candidate.description}\n지원 검토 메모\nDocker 필수\n마감일 2021-03-01` });
  assert.deepEqual(result.matched, ['Kotlin']);
  assert.deepEqual(result.missing, ['Redis']);
  assert.equal(result.score, 50);
  assert.equal(result.source, 'local');
  assert.equal(result.deadlineStatus, 'unverified');
  assert.equal(result.duplicate, null);
  assert.doesNotMatch(JSON.stringify(result), /예시 프로젝트|필수 요건|example\.org|Docker|2021/);
  assert.equal(jobs.all().length, 0);
  assert.equal(store.db.prepare('SELECT 1 FROM job_insights').get(), undefined);
});

test('기존 등록과 같은 방식으로 추적 주소, 회사와 직무, 원티드 원본 번호의 중복을 찾는다', async (t) => {
  const { store, jobs, screen } = await setup(t);
  const row = jobs.insert({ ...candidate, source: 'wanted', sourceId: '123', location: null, experience: null, fitScore: null });
  assert.equal(row.kind, 'added');
  jobs.update(row.job.id, { status: 'hidden' });
  store.db.exec('PRAGMA query_only = ON');
  for (const input of [
    { ...candidate, title: '새 제목', url: `${candidate.url}/?utm_source=test#apply` },
    { company: '(주)가상상점', title: candidate.title },
    { ...candidate, title: '다른 제목', url: 'https://www.wanted.co.kr/wd/123' },
  ]) {
    assert.deepEqual((await screen(input)).duplicate, { id: row.job.id, status: 'hidden' });
  }
  assert.equal((await screen({ ...candidate, url: 'https://example.org/posting/4' })).duplicate, null);
});

test('본문 누락, 모호한 날짜와 마감 경과를 구분하고 잘못된 입력은 거절한다', async (t) => {
  const { screen } = await setup(t);
  const listing = { company: candidate.company, title: 'Kotlin 개발자' };
  const empty = await screen(listing);
  assert.equal(empty.level, 'unknown');
  assert.match(empty.gaps.join(' '), /원문 링크.*공고 본문/);
  const expired = await screen({ ...listing, description: '마감일: 2021. 2. 1' });
  assert.equal(expired.deadline, '2021-02-01');
  assert.equal(expired.deadlineStatus, 'expired');
  assert.equal(expired.score, null);
  assert.match(expired.gaps.join(' '), /자격 요건/);
  const updated = await screen({ ...candidate, description: '마감일: 2021-02-01', deadline: '2099-02-01' });
  assert.equal(updated.deadline, null);
  assert.equal(updated.deadlineStatus, 'unverified');
  assert.match(updated.gaps.join(' '), /날짜가 다릅니다/);
  assert.equal((await screen({ ...listing, deadline: '2099-02-01' })).deadlineStatus, 'not_passed');
  for (const extra of [{ deadline: '2026-02-29' }, { profileId: 'other' }, { url: 'file:///example' }, { url: 'https://test:pwd@example.org' }]) {
    await screen({ ...candidate, ...extra }, true);
  }
});
