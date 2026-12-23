import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { getDocumentProxy } from 'unpdf';
import { renderResumeHtml } from '../../shared/render.js';
import type { ResumeRecord } from '../../shared/resume.js';
import type { AppContext, FeatureModule } from '../context.js';
import { JobsRepo } from '../jobs/repo.js';
import { PDF_FONT_BASE, PdfUnavailableError } from '../pdf.js';
import { reviewContent } from './contentReview.js';

type ParsedPdf = { content: Uint8Array; origin: 'submission' | 'editor'; text: string[] };
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PAGES = 100;
const MAX_TEXT = 300_000;

export class ReviewLimit extends Error {
  constructor() {
    super('PDF 검사는 10MB, 100쪽, 추출한 글자 30만 자까지 지원합니다.');
  }
}

export function pdfFingerprint({ origin, content, text }: ParsedPdf): string {
  // Chromium은 같은 편집본을 다시 인쇄해도 PDF 메타데이터의 생성 시각이 바뀐다.
  return createHash('sha256')
    .update(origin === 'submission' ? content : JSON.stringify([origin, text]))
    .digest('hex');
}

export async function parse(content: Uint8Array): Promise<string[]> {
  if (content.byteLength > MAX_BYTES) throw new ReviewLimit();
  // PDF.js가 전달된 버퍼의 소유권을 가져갈 수 있어 원본은 보관용으로 따로 유지한다.
  const pdf = await getDocumentProxy(new Uint8Array(content), {
    useWorkerFetch: false,
    disableAutoFetch: true,
    disableFontFace: true,
    useWasm: false,
    verbosity: 0,
  });
  try {
    if (pdf.numPages > MAX_PAGES) throw new ReviewLimit();
    const pages: string[] = [];
    let remaining = MAX_TEXT;
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const reader = page.streamTextContent().getReader();
      let text = '';
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const item of value.items) {
            if (typeof item.str !== 'string') continue;
            const piece = item.hasEOL ? `${item.str}\n` : item.str;
            remaining -= piece.length;
            if (remaining < 0) {
              await reader.cancel();
              throw new ReviewLimit();
            }
            text += piece;
          }
        }
        pages.push(text.trim());
      } finally {
        reader.releaseLock();
        page.cleanup();
      }
    }
    return pages;
  } finally {
    await pdf.loadingTask.destroy();
  }
}

export async function render(ctx: AppContext, record: ResumeRecord, compact = false) {
  if (!ctx.pdf) throw new PdfUnavailableError('이 서버에서는 PDF 출력을 사용할 수 없습니다.');
  const html = renderResumeHtml(record.data, { fontBase: PDF_FONT_BASE, template: compact ? 'compact' : record.data.template });
  if (Buffer.byteLength(html) > MAX_BYTES) throw new ReviewLimit();
  return ctx.pdf.render(html);
}

export async function readPdf(ctx: AppContext, record: ResumeRecord): Promise<ParsedPdf> {
  const submission = ctx.store.getSubmissionPdf(record.id);
  const content = submission?.content ?? (await render(ctx, record));
  return { content, origin: submission ? 'submission' : 'editor', text: await parse(content) };
}

const joined = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const digits = (value: string) => value.replace(/\D/g, '');

function dateIn(value: string) {
  const parts = /(?:19|20)\d\d(?:[년./-](?:0?[1-9]|1[0-2])(?!\d)(?:[월./-](?:0?[1-9]|[12]\d|3[01])(?!\d))?)?/.exec(value);
  return parts?.[0]
    .split(/\D/)
    .map((n) => n.padStart(2, '0'))
    .join('-');
}

export function pdfWarnings(record: ResumeRecord, pages: string[]): string[] {
  const issues: string[] = [];
  pages.forEach((page, i) => {
    if (!page.trim()) issues.push(`${i + 1}쪽에서 글자를 찾지 못했습니다. 빈 페이지나 이미지인지 확인하세요.`);
    else if (page.includes('\u0000') || /[\uFFFD\uE000-\uF8FF]|\?{3,}|□{2,}/u.test(page)) issues.push(`${i + 1}쪽에 깨진 글자로 보이는 부분이 있습니다.`);
  });
  const text = joined(pages.join('\n'));
  if (!text) return issues.length ? issues : ['PDF에서 글자를 읽을 수 없습니다.'];
  const { name, email, phone } = record.data.basics;
  if (!name.trim()) issues.push('편집본에 이름이 없습니다.');
  else if (!text.includes(joined(name))) issues.push('편집본에 적힌 이름을 PDF에서 찾지 못했습니다.');
  // 부속 문서에는 연락처가 생략될 수 있다. 기재된 연락처가 편집본과 다르면 유형에 관계없이 알린다.
  const type = joined(record.documentType);
  const attachment = /경력기술서|자기소개서|자소서|포트폴리오|coverletter|portfolio/u.test(type) && !/이력서|resume/u.test(type);
  const hasEmail = /[\w.+-]{1,80}@[\w.-]+\.[a-z]{2,}/i.test(text);
  const hasPhone = /(?:\+82|0)\d{1,2}[-.]?\d{3,4}[-.]?\d{4}/.test(text);
  if ((!attachment || hasEmail) && email?.trim() && !text.includes(joined(email))) issues.push('편집본에 적힌 이메일을 PDF에서 찾지 못했습니다.');
  if ((!attachment || hasPhone) && phone?.trim() && !digits(text).includes(digits(phone))) issues.push('편집본에 적힌 전화번호를 PDF에서 찾지 못했습니다.');
  if (!attachment && !hasEmail && !hasPhone && !email?.trim() && !phone?.trim()) issues.push('PDF에서 이메일이나 전화번호를 찾지 못했습니다.');
  // 같은 자격증 바로 뒤의 날짜를 대조한다. 연도만 적은 경우 월·일을 임의로 추정하지 않는다.
  let missing = 0;
  let dates = 0;
  for (const section of record.data.sections) {
    for (const entry of section.entries) {
      const key = joined(entry.title);
      if (!key) continue;
      const position = text.indexOf(key);
      if (position < 0) {
        missing++;
        continue;
      }
      if (section.kind !== 'certifications' || !entry.period) continue;
      const expected = dateIn(joined(entry.period));
      if (!expected) continue;
      const found = dateIn(text.slice(position + key.length, position + key.length + 60));
      if (!found?.startsWith(expected)) dates++;
    }
  }
  if (missing) issues.push(`편집본의 항목 제목 ${missing}개를 PDF에서 찾지 못했습니다. 최신 파일인지 확인하세요.`);
  if (dates) issues.push(`편집본과 일치하는 자격증 날짜를 ${dates}건 확인하지 못했습니다.`);
  return issues;
}

export const reviewModule: FeatureModule = {
  name: 'review',
  migrate() {},
  routes(ctx) {
    const app = new Hono();
    const jobs = new JobsRepo(ctx.db);
    function linked(jobId: string, resumeId: string) {
      if (!jobs.jobTargetForDocument(resumeId, jobId)) return null;
      return ctx.store.getResume(resumeId);
    }
    app.onError((error, c) => {
      if (error instanceof ReviewLimit) return c.json({ error: error.message }, 413);
      if (error instanceof PdfUnavailableError) return c.json({ error: error.message }, 503);
      return c.json({ error: 'PDF를 읽지 못했습니다. 파일이 손상되거나 암호로 보호되어 있는지 확인하세요.' }, 422);
    });
    app.use('*', async (c, next) => {
      await next();
      c.header('Cache-Control', 'private, no-store');
    });
    app.get('/:jobId/:resumeId', async (c) => {
      const { jobId, resumeId } = c.req.param();
      const record = linked(jobId, resumeId);
      if (!record) return c.json({ error: '이 공고에 연결된 문서를 찾을 수 없습니다.' }, 404);
      const target = c.req.query('target');
      if (target !== undefined && !/^(?:[1-9]|[1-4]\d|50)$/.test(target)) return c.json({ error: '목표 분량은 1~50쪽 사이의 정수로 입력하세요.' }, 400);
      const parsed = await readPdf(ctx, record);
      const { origin, text } = parsed;
      const pages = text.length;
      const warnings = pdfWarnings(record, text);
      let compactPages: number | null = null;
      if (target && pages > Number(target) && origin === 'editor') {
        if (record.data.template === 'compact') compactPages = pages;
        else {
          try {
            compactPages = (await parse(await render(ctx, record, true))).length;
          } catch {
            warnings.push('컴팩트 서식의 분량을 확인하지 못했습니다.');
          }
        }
      }
      const job = jobs.get(jobId);
      if (!job || !jobs.jobTargetForDocument(resumeId, jobId)) return c.json({ error: '공고에 연결된 문서를 찾을 수 없습니다.' }, 404);
      const contentReview = reviewContent(record, job, parsed);
      return c.json({ origin, pages, text, warnings, compactPages, fingerprint: pdfFingerprint(parsed), contentReview });
    });
    app.get('/:jobId/:resumeId/compact', async (c) => {
      const { jobId, resumeId } = c.req.param();
      const record = linked(jobId, resumeId);
      if (!record) return c.json({ error: '이 공고에 연결된 문서를 찾을 수 없습니다.' }, 404);
      if (ctx.store.hasSubmissionPdf(resumeId)) return c.json({ error: '제출용 PDF는 컴팩트 서식으로 변경할 수 없습니다.' }, 409);
      const content = await render(ctx, record, true);
      await parse(content);
      return c.body(new Uint8Array(content), 200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="resume-compact.pdf"' });
    });
    return app;
  },
};
