import type { Hono } from 'hono';
import { z } from 'zod';
import { essayIssues } from '../../shared/preparation.js';
import { collectItems, validateResume, type ResumeRecord } from '../../shared/resume.js';
import type { AppContext } from '../context.js';
import { JobsRepo } from '../jobs/repo.js';
import { PdfUnavailableError } from '../pdf.js';
import type { DraftBundle } from './drafts.js';
import { parse, pdfWarnings, render, ReviewLimit } from './review.js';

const editable = z.record(z.string().uuid(), z.string().trim().min(1).max(10_000));
const request = z.strictObject({
  kind: z.enum(['resume', 'career', 'essay', 'portfolio']),
  edits: editable.optional(),
  compact: z.boolean().optional(),
});
type Pending = { jobId: string; bundles: DraftBundle[]; signature: string; edits?: Record<string, string> };
const expired = { expired: true, error: '만료되었거나 이미 저장한 초안입니다. 공고에서 초안을 다시 만들어 주세요.' };

// 인코딩된 경고 전체가 한 HTTP 헤더 줄(8KiB)에 들어가야 한다.
// 한글이나 JSON이 중간에 잘리지 않도록 앞쪽의 온전한 경고만 남긴다.
function warningHeader(warnings: string[]): string {
  const limit = 8 * 1024 - Buffer.byteLength('X-Pdf-Warnings: \r\n');
  const encode = (items: string[]) => encodeURIComponent(JSON.stringify(items));
  const full = encode(warnings);
  if (full.length <= limit) return full;

  const summarize = (count: number) => encode([...warnings.slice(0, count), `이 밖에 경고 ${warnings.length - count}건이 있습니다.`]);
  let keep = 0;
  let end = warnings.length;
  while (end - keep > 1) {
    const count = Math.floor((keep + end) / 2);
    if (summarize(count).length <= limit) keep = count;
    else end = count;
  }
  return summarize(keep);
}

export function registerPreviewPdf(app: Hono, ctx: AppContext, pending: Map<string, Pending>) {
  const jobs = new JobsRepo(ctx.db);
  app.post('/:jobId/preview/:token/pdf', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const { jobId, token } = c.req.param();
    const result = request.safeParse(await c.req.json().catch(() => null));
    if (!result.success) return c.json({ error: '문서 종류와 수정할 문장을 확인하세요. 문장마다 1~10,000자까지 입력할 수 있습니다.' }, 400);
    const { kind, compact } = result.data;
    const state = pending.get(token);
    if (!state || state.jobId !== jobId || !jobs.get(jobId)) return c.json(expired, 409);
    const selected = state.bundles.find(({ doc }) => doc.kind === kind);
    if (!selected) return c.json({ error: '이 초안에 포함된 문서 종류를 선택하세요.' }, 400);

    // 여러 문서를 함께 입력하는 화면이다. 모든 문장 ID는 확인하고 선택한 문서의 복사본만 출력한다.
    const edits = result.data.edits ?? editable.safeParse(state.edits ?? {}).data;
    if (!edits) return c.json({ error: '임시 저장한 문장의 길이나 빈 내용을 확인하세요.' }, 400);
    const unknown = new Set(Object.keys(edits));
    for (const { doc } of state.bundles) {
      for (const id of collectItems(doc.data).keys()) unknown.delete(id);
    }
    if (unknown.size) return c.json({ error: '초안에 없는 문장입니다.' }, 400);
    const { data: original, documentType, title } = selected.doc;
    const data = structuredClone(original);
    for (const [id, item] of collectItems(data)) if (Object.hasOwn(edits, id)) item.text = edits[id]!;
    const issue = validateResume(data) ?? essayIssues({ ...selected.doc, data })[0];
    if (issue) return c.json({ error: issue }, 400);
    const record: ResumeRecord = { id: 'preview', updatedAt: '', title, documentType, data };
    try {
      const content = await render(ctx, record, compact);
      const pages = await parse(content);
      if (pending.get(token) !== state || !jobs.get(jobId)) return c.json(expired, 409);
      const warnings = pdfWarnings(record, pages);
      return c.body(new Uint8Array(content), 200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${kind}-preview.pdf"`,
        'X-Pdf-Pages': String(pages.length),
        'X-Pdf-Warnings': warningHeader(warnings),
      });
    } catch (error) {
      if (error instanceof ReviewLimit) return c.json({ error: error.message }, 413);
      if (error instanceof PdfUnavailableError) return c.json({ error: error.message }, 503);
      return c.json({ error: '초안 PDF를 만들거나 읽지 못했습니다. 문서 내용을 확인한 후 다시 시도하세요.' }, 422);
    }
  });
}
