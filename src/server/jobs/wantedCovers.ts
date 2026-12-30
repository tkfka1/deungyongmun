import sharp from 'sharp';
import type { Store } from '../db.js';
import { coverMimeType, saveJobCover } from './covers.js';
import type { JobsRepo } from './repo.js';
import { WANTED_IMAGE_ROOT, WANTED_ORIGIN, wantedPhotoPath, type FetchLike, type WantedListing } from './wanted.js';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REFERENCES = 300;
const TTL_MS = 20 * 60_000;
const companyName = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
type Reference = { path: string; company: string; expires: number };
// 검색과 등록은 별도 MCP 요청이다. 경로는 검색한 프로필의 서버 메모리에만 잠시 둔다.
const references = new WeakMap<Store, Map<string, Reference>>();

export function rememberWantedPhotos(store: Store, listings: WantedListing[]) {
  const photos = references.get(store) ?? new Map<string, Reference>();
  references.set(store, photos);
  const now = Date.now();
  for (const [id, ref] of photos) if (ref.expires <= now) photos.delete(id);
  for (const { sourceId, company, titlePhoto: path } of listings) {
    if (!/^\d{1,18}$/.test(sourceId)) continue;
    photos.delete(sourceId);
    if (!path || !wantedPhotoPath(path) || !company || company === '회사 미상' || company.length > 200) continue;
    photos.set(sourceId, { company: companyName(company), path, expires: now + TTL_MS });
    if (photos.size > MAX_REFERENCES) photos.delete(photos.keys().next().value!);
  }
}

// 크기 헤더가 없거나 실제 크기보다 작아도 최대 허용량을 넘으면 스트림을 중단한다.
async function readPhoto(response: Response) {
  const mimeType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (
    !response.ok ||
    response.redirected ||
    !response.body ||
    !mimeType ||
    !['image/jpeg', 'image/png', 'image/webp'].includes(mimeType) ||
    Number(response.headers.get('content-length')) > MAX_BYTES
  ) {
    await response.body?.cancel();
    return;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_BYTES) return;
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, size);
  if (coverMimeType(bytes) !== mimeType) return;
  if (size <= 675_000) return { mimeType, data: bytes.toString('base64') };
  // 큰 원본은 입력 한도 안에서만 줄인 뒤 일반 업로드와 같은 검증·저장 과정을 거친다.
  const file = sharp(bytes, { limitInputPixels: 12_000_000, failOn: 'warning' });
  if (((await file.metadata()).pages ?? 1) !== 1) return;
  const reduced = await file
    .autoOrient()
    .resize({ width: 1440, height: 1080, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 85, effort: 2 })
    .toBuffer();
  return { mimeType: 'image/webp', data: reduced.toString('base64') };
}

export async function attachWantedPhoto(store: Store, jobs: JobsRepo, jobId: string, fetchFn: FetchLike = fetch, batch?: AbortSignal): Promise<boolean> {
  try {
    const id = jobs.get(jobId)?.sourceId;
    const photo = id && references.get(store)?.get(id);
    if (!photo || !wantedPhotoPath(photo.path)) return false;
    const sourceUrl = `${WANTED_ORIGIN}/wd/${id}`;
    const eligible = () => {
      const job = jobs.get(jobId);
      return (
        !!job &&
        !batch?.aborted &&
        !job.cover &&
        !job.companyCover &&
        job.status !== 'hidden' &&
        job.source === 'wanted' &&
        job.sourceId === id &&
        job.url === sourceUrl &&
        companyName(job.company) === photo.company &&
        photo.expires > Date.now()
      );
    };
    if (!eligible()) return false;
    const timeout = AbortSignal.timeout(2400);
    const response = await fetchFn(WANTED_IMAGE_ROOT + photo.path, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'image/jpeg,image/png,image/webp' },
      signal: batch ? AbortSignal.any([batch, timeout]) : timeout,
    });
    const image = await readPhoto(response);
    if (!image || !eligible()) return false;
    await saveJobCover(store.db, jobId, { ...image, kind: 'company', sourceUrl }, eligible);
    return true;
  } catch {
    // 사진이 없거나 CDN에서 응답하지 않아도 등록된 공고는 유지한다.
    return false;
  }
}

// 회사당 하나씩만 받고 전체 작업에 제한 시간을 둔다.
export async function attachCollectedPhotos(store: Store, jobs: JobsRepo, ids: string[], fetchFn: FetchLike, request: AbortSignal) {
  if (!ids.length) return;
  const batch = AbortSignal.any([request, AbortSignal.timeout(4500)]);
  const queue = ids.values();
  async function worker() {
    for (const id of queue) {
      if (batch.aborted) return;
      await attachWantedPhoto(store, jobs, id, fetchFn, batch);
    }
  }
  await Promise.all(Array.from({ length: Math.min(ids.length, 4) }, worker));
}
