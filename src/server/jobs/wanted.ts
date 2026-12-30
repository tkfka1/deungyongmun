// 원티드 공개 공고 목록 API 클라이언트.
// based on chaeyong-ops (providers/wanted.mjs), MIT — URL 구성, 요청 헤더, 정규화, 차단 판별을 옮겨 왔다.
//
// 지키는 선:
// - 공개 목록 GET /api/v4/jobs 만 읽는다. 상세 페이지나 로그인 API는 건드리지 않는다.
// - 평범한 브라우저 같은 헤더만 보낸다. 페이지 수는 최대 5, 페이지 사이에 쉬어 간다.
// - 403·CloudFront·캡차 응답이 오면 바로 멈추고 이유를 알린다. 우회나 재시도는 하지 않는다.

export const WANTED_ORIGIN = 'https://www.wanted.co.kr';
export const WANTED_PAGE_LIMIT = 20;
export const WANTED_MAX_PAGES = 5;
export const WANTED_PAGE_DELAY_MS = 1000;
const TIMEOUT_MS = 15_000;

export const BROWSER_LIKE_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';

export const WANTED_BLOCKED_MESSAGE =
  '원티드가 이 컴퓨터의 요청을 막았습니다 (HTTP 403 / CloudFront). 서버·클라우드 IP는 막히는 경우가 많습니다. ' +
  '등용문은 차단을 우회하지 않습니다. 집이나 회사 네트워크에서 다시 시도하거나, 공고를 "공고 추가"로 붙여 넣으세요.';

/** 테스트에서 가짜로 바꿔 끼우는 fetch. 전역 fetch와 같은 모양이다. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface WantedListing {
  sourceId: string;
  /** 공개 목록에서 확인한 회사 이미지의 상대 경로. 내부 캐시에서만 사용한다. */
  titlePhoto?: string;
  url: string;
  company: string;
  title: string;
  location: string | null;
  experience: string | null;
}

export class WantedBlockedError extends Error {
  constructor() {
    super(WANTED_BLOCKED_MESSAGE);
    this.name = 'WantedBlockedError';
  }
}

export function wantedRequestHeaders(): Record<string, string> {
  return {
    'User-Agent': BROWSER_LIKE_USER_AGENT,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
    Referer: `${WANTED_ORIGIN}/`,
  };
}

export function buildWantedApiUrl(keyword: string, limit: number, offset: number, years = -1): string {
  const params = new URLSearchParams({
    country: 'kr',
    locations: 'all',
    years: String(years),
    job_sort: 'job.latest_order',
    limit: String(limit),
    offset: String(offset),
  });
  if (keyword) params.set('keyword', keyword);
  return `${WANTED_ORIGIN}/api/v4/jobs?${params}`;
}

export function isBlockedBody(body: string): boolean {
  return /cloudfront|request blocked|attention required|captcha|cf-chl/i.test(body);
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/** 목록에 경력 범위(annual_from/annual_to)가 오면 "경력 3~7년" 꼴로 바꾼다. 없으면 null. */
function experienceText(job: Record<string, unknown>): string | null {
  const from = int(job.annual_from);
  const to = int(job.annual_to);
  if (job.is_newbie === true && (from === null || from === 0)) return to && to > 0 ? `신입~${to}년` : '신입';
  if (from === null) return null;
  if (from === 0 && (to === null || to === 0)) return '신입';
  if (to === null || to >= 100) return `경력 ${from}년 이상`;
  return from === to ? `경력 ${from}년` : `경력 ${from}~${to}년`;
}

// 원티드가 반환한 경로에서도 숫자 회사 번호와 파일 이름만 남긴다. 외부 주소, 쿼리, 경로 이동은 허용하지 않는다.
export const WANTED_IMAGE_ROOT = 'https://static.wanted.co.kr/images/company/';
export function wantedPhotoPath(path: string): boolean {
  return /^\d{1,16}\/[a-zA-Z0-9_-]{1,180}\.(?:jpe?g|png|webp)$/i.test(path);
}

function titlePhoto(job: Record<string, unknown>) {
  const image = job.title_img as Record<string, unknown> | undefined;
  const companyId = (job.company as Record<string, unknown> | undefined)?.id;
  for (const raw of [image?.origin, image?.thumb]) {
    if (typeof raw !== 'string' || !raw.startsWith(WANTED_IMAGE_ROOT)) continue;
    const path = raw.slice(WANTED_IMAGE_ROOT.length);
    if (wantedPhotoPath(path) && (companyId == null || path.split('/')[0] === String(companyId))) return path;
  }
}

export function normalizeWantedJob(raw: unknown): WantedListing | null {
  if (!raw || typeof raw !== 'object') return null;
  const job = raw as Record<string, unknown>;
  const id = job.id;
  if (typeof id !== 'number' && typeof id !== 'string') return null;
  const sourceId = String(id).trim();
  if (!/^\d+$/.test(sourceId)) return null;
  const title = str(job.position);
  if (!title) return null;
  const company = str((job.company as Record<string, unknown> | undefined)?.name) || '회사 미상';
  const photo = titlePhoto(job);
  const addr = job.address as Record<string, unknown> | undefined;
  const location = addr ? [str(addr.location), str(addr.district)].filter(Boolean).join(' ') : '';
  return {
    sourceId,
    ...(photo ? { titlePhoto: photo } : {}),
    url: `${WANTED_ORIGIN}/wd/${sourceId}`,
    company,
    title,
    location: location || null,
    experience: experienceText(job),
  };
}

export interface WantedFetchOptions {
  keyword: string;
  maxPages: number;
  years?: number;
  fetch: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

export interface WantedFetchResult {
  listings: WantedListing[];
  /** 중간 페이지에서 멈췄으면 그 이유 */
  errors: string[];
}

async function fetchPage(fetchFn: FetchLike, url: string): Promise<{ data: unknown[]; hasNext: boolean }> {
  let res: Response;
  try {
    res = await fetchFn(url, { method: 'GET', headers: wantedRequestHeaders(), redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    const why = err instanceof Error && err.name === 'TimeoutError' ? '응답이 너무 늦습니다' : '네트워크 오류';
    throw new Error(`원티드에 연결하지 못했습니다 (${why}).`);
  }
  const body = await res.text().catch(() => '');
  if (res.status === 403 || res.status === 429 || (!res.ok && isBlockedBody(body))) {
    if (res.status === 429) throw new Error('원티드가 요청이 너무 많다고 응답했습니다 (HTTP 429). 잠시 뒤에 다시 시도하세요.');
    throw new WantedBlockedError();
  }
  if (!res.ok) throw new Error(`원티드 응답 오류 (HTTP ${res.status}).`);
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    if (isBlockedBody(body)) throw new WantedBlockedError();
    throw new Error('원티드 응답을 읽지 못했습니다 (JSON이 아님).');
  }
  const data = (json as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new Error('원티드 응답 형식이 예상과 다릅니다.');
  const links = (json as { links?: { next?: unknown } }).links;
  return { data, hasNext: !!links?.next };
}

/** 공고 목록을 페이지 단위로 가져온다. 첫 페이지에서 실패하면 예외를 던지고, 이후 페이지 실패는 errors에 담는다. */
export async function fetchWantedListings(opts: WantedFetchOptions): Promise<WantedFetchResult> {
  const maxPages = Math.min(Math.max(1, Math.floor(opts.maxPages)), WANTED_MAX_PAGES);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const listings: WantedListing[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (let page = 0; page < maxPages; page++) {
    const url = buildWantedApiUrl(opts.keyword, WANTED_PAGE_LIMIT, page * WANTED_PAGE_LIMIT, opts.years ?? -1);
    let result: { data: unknown[]; hasNext: boolean };
    try {
      result = await fetchPage(opts.fetch, url);
    } catch (err) {
      if (page === 0) throw err;
      errors.push(`${page + 1}쪽에서 멈췄습니다: ${(err as Error).message}`);
      break;
    }
    for (const raw of result.data) {
      const item = normalizeWantedJob(raw);
      if (!item || seen.has(item.sourceId)) continue;
      seen.add(item.sourceId);
      listings.push(item);
    }
    if (result.data.length === 0 || !result.hasNext) break;
    if (page + 1 < maxPages) await sleep(WANTED_PAGE_DELAY_MS);
  }
  return { listings, errors };
}
