import { z } from 'zod';
import { postingDeadline } from './posting.js';
import { extractPageText } from './publicPage.js';
import type { JobsRepo } from './repo.js';
import type { FetchLike } from './wanted.js';

const token = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/);
const filter = z.string().trim().min(1).max(160).optional();
export const companySearch = z.strictObject({
  provider: z.enum(['ashby', 'greenhouse', 'lever']),
  board: token.describe('공식 채용 게시판의 회사 식별자. URL은 입력하지 마세요.'),
  keyword: filter.describe('직무명. 쉼표로 구분한 검색어 중 하나가 일치하면 표시합니다.'),
  location: filter.describe('근무지. 여러 표기는 쉼표로 구분합니다.'),
  postingId: token.optional().describe('같은 게시판에서 한 공고만 다시 확인할 때 사용합니다.'),
  includeSaved: z.boolean().default(false),
  offset: z.number().int().min(0).max(10000).default(0),
  limit: z.number().int().min(1).max(5).default(3),
});
type Search = z.infer<typeof companySearch>;
export type BoardContext = { jobs: Pick<JobsRepo, 'findDuplicate'>; fetch?: FetchLike };
type Row = Record<string, unknown>;
const row = (value: unknown): Row => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const MAX_BYTES = 12 * 1024 * 1024;
const MAX_TEXT = 40_000;
export class BoardError extends Error {}

export async function readBoardJson(url: string, fetchFn: FetchLike, signal: AbortSignal, maxBytes = MAX_BYTES) {
  const response = await fetchFn(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal,
  });
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (
    response.status !== 200 ||
    response.redirected ||
    !response.body ||
    type !== 'application/json' ||
    Number(response.headers.get('content-length')) > maxBytes
  ) {
    await response.body?.cancel();
    if (response.status !== 200) throw new BoardError(`채용 게시판에 접근하지 못했습니다 (HTTP ${response.status}).`);
    throw new BoardError('채용 게시판 응답의 형식과 크기를 확인해 주세요.');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.length;
    if (size > maxBytes) throw new BoardError('채용 게시판 응답 크기가 한도를 초과했습니다.');
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks, size).toString('utf8')) as unknown;
}

function date(value: unknown) {
  const stamp = typeof value === 'number' ? value : Date.parse(text(value));
  return Number.isFinite(new Date(stamp).getTime()) ? new Date(stamp).toISOString() : null;
}

function matches(value: string, terms?: string) {
  if (!terms) return true;
  const normalized = value.normalize('NFKC').toLowerCase();
  return terms
    .normalize('NFKC')
    .toLowerCase()
    .split(',')
    .some((term) => term.trim() && normalized.includes(term.trim()));
}

function candidate(item: Row, criteria: Search) {
  const { provider, board, postingId, keyword, location } = criteria;
  const gh = provider === 'greenhouse';
  const lever = provider === 'lever';
  // Greenhouse의 인재풀 공고와 Ashby의 링크 전용 공고는 제외한다.
  if ((gh && item.internal_job_id === null) || (provider === 'ashby' && item.isListed !== true)) return;
  const source = text(gh ? item.absolute_url : lever ? item.hostedUrl : item.jobUrl);
  const root = gh ? `https://job-boards.greenhouse.io/${board}/jobs/` : `https://${lever ? 'jobs.lever.co' : 'jobs.ashbyhq.com'}/${board}/`;
  const hosted = source.slice(0, root.length).toLowerCase() === root.toLowerCase();
  const id = typeof item.id === 'number' ? String(item.id) : text(item.id) || (!gh && hosted ? source.slice(root.length).split(/[?#]/, 1)[0].trim() : '');
  if (!token.safeParse(id).success || (gh && !/^\d+$/.test(id)) || (postingId && postingId !== id)) return;
  const title = text(lever ? item.text : item.title);
  if (!title || title.length > 300 || !matches(title, keyword)) return;
  const categories = row(item.categories);
  if (list(categories.allLocations).length > 500 || list(item.secondaryLocations).length > 500) return;
  const places = gh
    ? [row(item.location).name]
    : lever
      ? [categories.location, ...list(categories.allLocations)]
      : [item.location, ...list(item.secondaryLocations).map((v) => row(v).location)];
  const place = [...new Set(places.map(text).filter(Boolean))].join(' · ');
  if (!matches(place, location)) return;
  const company = text(item.company_name);
  const url = `${root}${id}`;
  const deadline = date(item.application_deadline);
  if (deadline && Date.parse(deadline) <= Date.now()) return;
  return {
    item,
    source,
    summary: { company: company.slice(0, 200) || board, title, url, location: place.slice(0, 200) || null },
    info: {
      postingId: id,
      companyFromBoard: !company,
      publishedAt: date(item.publishedAt ?? item.first_published),
      updatedAt: date(item.updated_at),
      createdAt: date(item.createdAt),
      deadline,
    },
  };
}

function description(item: Row, provider: Search['provider']) {
  if (provider === 'greenhouse') {
    // Greenhouse는 HTML 전체를 엔티티로 인코딩한다.
    const encoded = text(item.content);
    return extractPageText(encoded.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
  }
  const main = text(item.descriptionPlain) || extractPageText(text(item.descriptionHtml ?? item.description));
  if (provider === 'ashby') return main;
  if (list(item.lists).length > 100) throw new BoardError('공고의 항목 수가 한도를 초과했습니다.');
  const sections = list(item.lists).flatMap((part) => [text(row(part).text), extractPageText(text(row(part).content))]);
  return [main, ...sections, text(item.salaryDescriptionPlain), text(item.additionalPlain) || extractPageText(text(item.additional))]
    .filter(Boolean)
    .join('\n');
}

export async function searchCompanyBoard(criteria: Search, context: BoardContext, signal: AbortSignal) {
  const { provider, board, offset, limit, includeSaved } = criteria;
  const request = context.fetch ?? fetch;
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const urls = {
    ashby: `https://api.ashbyhq.com/posting-api/job-board/${board}`,
    greenhouse: `https://boards-api.greenhouse.io/v1/boards/${board}/jobs`,
    lever: `https://api.lever.co/v0/postings/${board}?mode=json`,
  };
  // 외부 요청에는 게시판 식별자와 공급자가 발급한 숫자 ID만 쓴다. 검색과 중복 확인은 프로필 안에서 처리한다.
  const response = await readBoardJson(urls[provider], request, timeout);
  const rows = provider === 'lever' ? response : row(response).jobs;
  if (!Array.isArray(rows) || rows.length > 10000) throw new BoardError('채용 게시판의 공고 목록을 확인할 수 없습니다.');
  const candidates = [];
  const seen = new Set<string>();
  for (const value of rows) {
    const job = candidate(row(value), criteria);
    if (!job || seen.has(job.info.postingId)) continue;
    seen.add(job.info.postingId);
    const { info } = job;
    candidates.push({ ...job, order: info.publishedAt ?? info.createdAt ?? info.updatedAt ?? '' });
  }
  candidates.sort((a, b) => b.order.localeCompare(a.order) || a.info.postingId.localeCompare(b.info.postingId));
  const page = [];
  let count = 0;
  for (const { source, summary, info, item } of candidates) {
    const saved =
      context.jobs.findDuplicate(summary) ??
      (source && source !== summary.url && source.length <= 2000 ? context.jobs.findDuplicate({ ...summary, url: source }) : null);
    if (saved && !includeSaved) continue;
    count++;
    if (count <= offset) continue;
    if (page.length === limit) break;
    page.push({ summary, info, item, savedJobId: saved?.id ?? null });
  }
  const listings = [];
  let cursor = offset;
  let totalChars = 0;
  let skipped = 0;
  for (const { summary, info, item, savedJobId } of page) {
    // 수백 건의 공고 본문을 한꺼번에 받지 않도록 Greenhouse 상세는 현재 쪽에서만 요청한다.
    let detail = item;
    if (provider === 'greenhouse') {
      detail = row(await readBoardJson(`${urls.greenhouse}/${info.postingId}`, request, timeout, 1024 * 1024));
      if (String(detail.id) !== info.postingId || text(detail.title) !== summary.title) throw new BoardError('공고가 변경됐습니다. 다시 검색해 주세요.');
    }
    const body = description(detail, provider);
    const deadline = date(detail.application_deadline) ?? info.deadline ?? postingDeadline(body);
    const now = new Date();
    const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const expired = deadline && (deadline.length === 10 ? deadline < today : Date.parse(deadline) <= now.getTime());
    if (!body || expired) {
      skipped++;
      cursor++;
      continue;
    }
    if (listings.length && totalChars + body.length > MAX_TEXT) break;
    listings.push({
      ...info,
      deadline,
      savedJobId,
      descriptionTruncated: body.length >= MAX_TEXT,
      posting: { ...summary, description: body.slice(0, MAX_TEXT) },
    });
    totalChars += body.length;
    cursor++;
  }
  return { provider, board, checkedAt: new Date().toISOString(), listings, skipped, nextOffset: cursor < count ? cursor : null };
}
