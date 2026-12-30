import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Hono } from 'hono';
import sharp from 'sharp';
import { z } from 'zod';
import type { JobCover } from '../../shared/job.js';
import type { AppContext } from '../context.js';
import type { InsertOutcome, JobsRepo, NewJob } from './repo.js';

// 출처는 사용자에게 보여 주는 링크다. 서버는 출처 주소에서 파일을 가져오지 않는다.
const source = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => {
    if (!/^https:\/\//i.test(value) || /[\p{Cc}\\]/u.test(value) || !URL.canParse(value)) return false;
    const url = new URL(value);
    return !url.username && !url.password;
  });

export const coverInput = z.strictObject({
  kind: z.enum(['posting', 'company']),
  sourceUrl: source.optional(),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  data: z.string().min(16).max(900_000),
  expectedRevision: z.string().uuid().optional(),
});

export class CoverError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

export function coverMimeType(bytes: Buffer) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
}

// SQLite 쓰기 잠금을 잡기 전에 디코딩과 축소를 마친다. 원본 바이트와 EXIF 등은 저장하지 않는다.
async function prepareCover(input: unknown) {
  const parsed = coverInput.safeParse(input);
  if (!parsed.success) throw new CoverError('이미지와 출처를 확인해 주세요. 출처는 로그인 정보가 없는 HTTPS 주소만 쓸 수 있습니다.');
  const { data, mimeType, kind, sourceUrl, expectedRevision } = parsed.data;
  const bytes = Buffer.from(data, 'base64');
  if (bytes.toString('base64') !== data || coverMimeType(bytes) !== mimeType) throw new CoverError('JPEG, PNG, WebP 이미지 파일을 확인해 주세요.');
  const meta: JobCover = { revision: randomUUID(), kind, ...(sourceUrl ? { sourceUrl } : {}) };
  try {
    const file = sharp(bytes, { limitInputPixels: 32_000_000, failOn: 'warning' });
    const info = await file.metadata();
    if (`image/${info.format}` !== mimeType || (info.pages ?? 1) !== 1) throw new Error();
    const resize = (width: number, height: number, quality: number) =>
      file
        .clone()
        .autoOrient()
        .resize({ width, height, fit: 'inside', withoutEnlargement: true })
        .webp({ quality, effort: 3, smartSubsample: true })
        .toBuffer();
    const thumb = await resize(640, 960, 82);
    const wide = await resize(1680, 2200, 87);
    const full = await resize(3200, 4800, 92);
    return { meta, expectedRevision, thumb, wide, full };
  } catch {
    throw new CoverError('이미지를 열 수 없습니다. 3,200만 픽셀 이하의 정지 이미지로 다시 시도하세요.');
  }
}

const conflict = '공고 이미지가 변경되었습니다. 공고를 다시 열어 확인하세요.';

function storeCover(db: DatabaseSync, jobId: string, cover: Awaited<ReturnType<typeof prepareCover>>) {
  const { meta, expectedRevision, thumb, wide, full } = cover;
  const values = [meta.revision, meta.kind, meta.sourceUrl ?? null, thumb, wide, full, jobId];
  // 이미지가 처리되는 동안 공고가 삭제됐거나 다른 탭에서 먼저 저장했을 수 있다.
  const result = expectedRevision
    ? db
        .prepare(
          'UPDATE job_covers SET revision=?,kind=?,source_url=?,thumb=?,wide=?,full_image=?,sequence=(SELECT MAX(sequence)+1 FROM job_covers) WHERE job_id=? AND revision=?',
        )
        .run(...values, expectedRevision)
    : db
        .prepare(
          'INSERT INTO job_covers(revision,kind,source_url,thumb,wide,full_image,job_id,sequence) SELECT ?,?,?,?,?,?,id,(SELECT COALESCE(MAX(sequence),0)+1 FROM job_covers) FROM jobs WHERE id=? ON CONFLICT(job_id) DO NOTHING',
        )
        .run(...values);
  if (!result.changes) {
    if (!db.prepare('SELECT 1 FROM jobs WHERE id=?').get(jobId)) throw new CoverError('공고를 찾을 수 없습니다.', 404);
    throw new CoverError(conflict, 409);
  }
  return meta;
}

export async function saveJobCover(db: DatabaseSync, jobId: string, input: unknown, guard?: () => boolean) {
  const cover = await prepareCover(input);
  if (guard && !guard()) throw new CoverError(conflict, 409);
  return storeCover(db, jobId, cover);
}

export async function insertWithCover(db: DatabaseSync, repo: JobsRepo, job: NewJob, input: unknown): Promise<InsertOutcome> {
  if (input === undefined) {
    const outcome = repo.insert(job);
    if (outcome.kind === 'added') outcome.job = repo.get(outcome.job.id)!;
    return outcome;
  }
  const cover = await prepareCover(input);
  if (cover.expectedRevision) throw new CoverError('새 공고에는 기존 이미지 버전을 지정할 수 없습니다.');
  db.exec('BEGIN IMMEDIATE');
  try {
    const outcome = repo.insert(job);
    if (outcome.kind === 'added') outcome.job.cover = storeCover(db, outcome.job.id, cover);
    db.exec('COMMIT');
    return outcome;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function registerCovers(app: Hono, { db, publish }: AppContext) {
  app.get('/:id/cover', (c) => {
    const size = c.req.query('size') ?? 'full';
    if (size !== 'thumb' && size !== 'wide' && size !== 'full') return c.json({ error: '이미지 크기를 확인해 주세요.' }, 400);
    const column = size === 'full' ? 'full_image' : size;
    const revision = c.req.query('revision') ?? null;
    const row = db
      .prepare(`SELECT ${column} AS image FROM job_covers WHERE job_id=? AND (? IS NULL OR revision=?)`)
      .get(c.req.param('id'), revision, revision) as { image: Uint8Array } | undefined;
    if (!row) return c.json({ error: '공고 이미지를 찾을 수 없습니다.' }, 404);
    return c.body(new Uint8Array(row.image), 200, {
      'Content-Type': 'image/webp',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
  });
  app.put('/:id/cover', async (c) => {
    const id = c.req.param('id');
    try {
      const meta = await saveJobCover(db, id, await c.req.json().catch(() => null));
      publish?.('job.updated', { id });
      return c.json(meta);
    } catch (error) {
      if (error instanceof CoverError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  });
  app.delete('/:id/cover', (c) => {
    const id = c.req.param('id');
    const revision = c.req.query('revision');
    if (!revision) return c.json({ error: '삭제할 이미지의 버전을 확인해 주세요.' }, 400);
    if (!db.prepare('DELETE FROM job_covers WHERE job_id=? AND revision=?').run(id, revision).changes) {
      if (!db.prepare('SELECT 1 FROM job_covers WHERE job_id=?').get(id)) return c.json({ error: '공고 이미지를 찾을 수 없습니다.' }, 404);
      return c.json({ error: conflict }, 409);
    }
    publish?.('job.updated', { id });
    return c.body(null, 204);
  });
}
