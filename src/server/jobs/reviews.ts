import { createHash, randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Hono } from 'hono';
import { z } from 'zod';
import type { JobPosting, JobReview } from '../../shared/job.js';
import type { Store } from '../db.js';
import { agentComparison } from './insights.js';
import { postingDeadline } from './posting.js';
import type { JobsRepo } from './repo.js';

interface Row {
  revision: string;
  question: string | null;
  requested_at: string | null;
  answer: string | null;
  basis: string | null;
}

function read(store: Store, id: string) {
  return store.db.prepare('SELECT * FROM job_reviews WHERE job_id=?').get(id) as unknown as Row | undefined;
}

function view(row: Row | undefined, basis: () => string): JobReview {
  return {
    revision: row?.revision ?? null,
    pending: row?.question && row.requested_at ? { question: row.question, requestedAt: row.requested_at } : null,
    answer: row?.answer ? { ...JSON.parse(row.answer), outdated: row.basis !== basis() } : null,
  };
}

const change = z.strictObject({ revision: z.string().min(1).max(64).nullable(), question: z.string().trim().min(1).max(500).nullable() });

export function registerReviewRoutes(app: Hono, store: Store, jobs: JobsRepo, now: () => Date) {
  const current = (job: JobPosting) => view(read(store, job.id), () => agentComparison(store, jobs, job, now()).reviewBasis());
  app.get('/:id/review', (c) => {
    const job = jobs.get(c.req.param('id'));
    if (!job) return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
    return c.json(current(job));
  });
  app.put('/:id/review', async (c) => {
    const input = change.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: '검토 질문은 1~500자로 입력하세요.' }, 400);
    const job = jobs.get(c.req.param('id'));
    if (!job) return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
    const { question, revision } = input.data;
    const row = read(store, job.id);
    if ((row?.revision ?? null) !== revision) return c.json({ error: '검토 내용이 변경됐습니다. 최신 내용을 확인하세요.' }, 409);
    // 취소 후에도 버전을 갱신해야 이전에 준비한 답변이 뒤늦게 저장되지 않는다.
    if ((row?.question ?? null) !== question) {
      store.db
        .prepare(`INSERT INTO job_reviews(job_id,revision,question,requested_at) VALUES(?,?,?,?)
        ON CONFLICT(job_id) DO UPDATE SET revision=excluded.revision,question=excluded.question,requested_at=excluded.requested_at`)
        .run(job.id, randomUUID(), question, question ? now().toISOString() : null);
    }
    return c.json(current(job));
  });
}

// 지원 의견과 행 분류는 별도로 저장한다. 검토 도중 프로필, 공고 또는 질문이 달라지면 저장을 거절한다.
export function reviewContext(store: Store, job: JobPosting, basis: string) {
  const row = read(store, job.id);
  const reviewRevision = createHash('sha256')
    .update(JSON.stringify([store.path, basis, row?.revision]))
    .digest('hex');
  const { pending, answer } = view(row, () => basis);
  return { reviewRevision, reviewRequest: pending, previousReview: answer, deadline: postingDeadline(job.description) };
}

export function registerReviewTools(server: McpServer, store: Store, jobs: JobsRepo, write: boolean) {
  const output = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
  const fail = (error: string) => ({ ...output({ error }), isError: true });
  server.registerTool(
    'list_job_review_requests',
    {
      description:
        '이 프로필에서 사용자가 검토를 요청하고 아직 답변이 없는 공고를 오래된 순으로 읽습니다. 각 jobId로 analyze_job을 호출해 현재 질문과 reviewRevision을 확인하세요. 읽어도 목록에서 지우지 않습니다.',
      inputSchema: z.strictObject({ limit: z.number().int().min(1).max(50).default(20), offset: z.number().int().min(0).default(0) }),
      annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
    },
    ({ limit, offset }) =>
      output(
        store.db
          .prepare(`SELECT j.id AS jobId,j.title,j.company,r.requested_at AS requestedAt
    FROM job_reviews r JOIN jobs j ON j.id=r.job_id WHERE r.question IS NOT NULL ORDER BY r.requested_at,r.job_id LIMIT ? OFFSET ?`)
          .all(limit, offset),
      ),
  );
  if (!write) return;
  const line = z.string().trim().min(1).max(1000);
  server.registerTool(
    'save_job_review',
    {
      description:
        '사용자가 승인한 지원 의견을 이 공고에 저장합니다. analyze_job에서 읽은 reviewRevision과 지원 추천(recommend), 확인 필요(check), 보류(pass) 중 하나, 확인된 근거(reason), 우려점이나 확인할 조건(concern), 다음 행동(nextStep)을 보냅니다. 이전 의견을 교체하고 대기 요청을 완료합니다. 지원 상태, 이력서, 점수는 유지합니다.',
      inputSchema: z.strictObject({
        jobId: z.string().min(1).max(128),
        reviewRevision: z.string().length(64),
        decision: z.enum(['recommend', 'check', 'pass']),
        reason: line,
        concern: line,
        nextStep: line,
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    ({ jobId, reviewRevision, ...input }) => {
      const job = jobs.get(jobId);
      if (!job) return fail('공고를 찾을 수 없습니다.');
      const now = new Date();
      const comparison = agentComparison(store, jobs, job, now);
      const basis = comparison.reviewBasis();
      const current = reviewContext(store, job, basis);
      if (reviewRevision !== current.reviewRevision) return fail('공고, 경력 또는 검토 요청이 바뀌었습니다. analyze_job으로 다시 확인하세요.');
      if (input.decision === 'recommend' && !comparison.lines.length) return fail('공고 본문이 부족합니다. 요건을 확인하거나 확인 필요로 저장하세요.');
      const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      if (input.decision === 'recommend' && current.deadline && current.deadline < today) return fail('접수 기한이 지난 공고입니다. 마감일을 다시 확인하세요.');
      const reviewedAt = now.toISOString();
      store.db
        .prepare(`INSERT INTO job_reviews(job_id,revision,basis,answer) VALUES(?,?,?,?)
      ON CONFLICT(job_id) DO UPDATE SET revision=excluded.revision,basis=excluded.basis,answer=excluded.answer,question=NULL,requested_at=NULL`)
        .run(jobId, randomUUID(), basis, JSON.stringify({ ...input, reviewedAt }));
      return output({ jobId, decision: input.decision, reviewedAt });
    },
  );
}
