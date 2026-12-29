import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { essayIssues, type DraftCheckpoint, type DraftKind, type EssayQuestion, type RestoredDraft, type SourceChange } from '../../shared/preparation.js';
import { draftWithEdits, editProblem } from '../../shared/draftEdits.js';
import { inspectDraft, consult, ReviewInputError } from './inspect.js';
import { validateResume } from '../../shared/resume.js';
import { jobResume, type JobPosting } from '../../shared/job.js';
import type { FeatureModule } from '../context.js';
import { JobsRepo } from '../jobs/repo.js';
import { registerPreviewPdf } from './previewPdf.js';
import { draftRequest, makeDrafts, materials, rewrite, type DraftBundle, type Reference } from './drafts.js';

interface Pending {
  jobId: string;
  signature: string;
  bundles: DraftBundle[];
  warnings: string[];
  matched?: boolean;
  primaryOnly?: boolean;
  revision?: string;
  edits?: Record<string, string>;
}
interface StoredDraft {
  revision: string;
  savedAt: string;
  signature: string;
  bundles: string;
  warnings: string;
  edits: string;
}
interface StoredSource {
  id: string;
  kind: DraftKind;
  refs: string;
  questions: string;
}
const checkpointRequest = z.strictObject({
  token: z.string().uuid(),
  revision: z.string().uuid().optional(),
  edits: z.record(z.string().uuid(), z.string().max(10000)),
});
const finalEdits = z.record(z.string().uuid(), z.string().trim().min(1).max(10000));
const saveRequest = z.object({
  primaryOnly: z.boolean().optional(),
  token: z.string().uuid(),
  revision: z.string().uuid().optional(),
  edits: finalEdits.optional(),
});
const inspectRequest = saveRequest.extend({
  kind: z.enum(['resume', 'career', 'essay', 'portfolio']),
  ...draftRequest.pick({ providerId: true, model: true }).shape,
});
const noMatch = '포트폴리오에서 이 공고에 맞는 경력이나 프로젝트, 기술을 찾지 못했습니다.';
const exists = '이미 연결된 이력서나 작성 중인 초안이 있습니다.';
const conflict = { error: '임시 저장한 초안이 변경되었거나 삭제되었습니다. 최신 초안을 다시 확인해 주세요.' };

export const preparationModule: FeatureModule = {
  name: 'preparation',
  migrate(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS document_sources (
      resume_id TEXT PRIMARY KEY REFERENCES resumes(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, refs TEXT NOT NULL, questions TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS draft_checkpoints (
      job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      revision TEXT NOT NULL, saved_at TEXT NOT NULL, signature TEXT NOT NULL,
      bundles TEXT NOT NULL, warnings TEXT NOT NULL, edits TEXT NOT NULL
    )`);
  },
  routes(ctx) {
    const app = new Hono();
    // 파싱 오류에는 저장된 원문 일부가 포함될 수 있다.
    app.onError((_err, c) => c.json({ error: '서류를 처리하지 못했습니다. 다시 시도해 주세요.' }, 500));
    const { db, store } = ctx;
    const repo = new JobsRepo(db);
    // 미리보기는 메모리에만 두고, 명시적으로 임시 저장한 문서와 수정 내용만 DB에 보관한다.
    const pending = new Map<string, Pending>();
    registerPreviewPdf(app, ctx, pending);

    function preview(state: Pending) {
      const token = randomUUID();
      while (pending.size >= 10) pending.delete(pending.keys().next().value!);
      pending.set(token, state);
      setTimeout(() => pending.delete(token), 30 * 60 * 1000).unref();
      return { token, documents: state.bundles.map((b) => b.doc), warnings: state.warnings };
    }

    function checkpoint(jobId: string): StoredDraft | undefined {
      return db.prepare('SELECT revision,saved_at AS savedAt,signature,bundles,warnings,edits FROM draft_checkpoints WHERE job_id=?').get(jobId) as unknown as
        | StoredDraft
        | undefined;
    }

    function hasResumeOrDraft(jobId: string) {
      return !!(jobResume(repo.documentsForJob(jobId), repo.resumeForJob(jobId), store.defaultDocumentType()) || checkpoint(jobId));
    }

    function metadata(job: JobPosting, { revision, savedAt, signature }: StoredDraft, bundles: DraftBundle[]): DraftCheckpoint {
      return { revision, savedAt, stale: materials(ctx, job).signature !== signature, kinds: bundles.map(({ doc }) => doc.kind) };
    }

    function discard(jobId: string, revision: string) {
      return db.prepare('DELETE FROM draft_checkpoints WHERE job_id=? AND revision=?').run(jobId, revision).changes;
    }

    app.get('/checkpoints', (c) => {
      const rows = db.prepare('SELECT job_id FROM draft_checkpoints ORDER BY saved_at DESC, job_id').all();
      return c.json(rows.map((row) => row.job_id));
    });
    app.get('/:jobId/checkpoint', (c) => {
      const job = repo.get(c.req.param('jobId'));
      if (!job) return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
      const row = checkpoint(job.id);
      return c.json(row ? metadata(job, row, JSON.parse(row.bundles)) : null);
    });
    app.post('/:jobId/checkpoint', async (c) => {
      const parsed = checkpointRequest.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: '임시 저장할 문장과 초안을 확인해 주세요.' }, 400);
      const { token, edits, revision } = parsed.data;
      const state = pending.get(token);
      const job = repo.get(c.req.param('jobId'));
      if (!job || state?.jobId !== job.id) return c.json({ expired: true, error: '미리보기가 만료되었습니다. 초안을 다시 열어 주세요.' }, 409);
      if (state.revision && state.revision !== revision) return c.json(conflict, 409);
      const problem = editProblem(
        state.bundles.map((b) => b.doc),
        edits,
      );
      if (problem) return c.json({ error: problem }, 400);
      const row: StoredDraft = {
        revision: randomUUID(),
        savedAt: new Date().toISOString(),
        signature: state.signature,
        bundles: JSON.stringify(state.bundles),
        warnings: JSON.stringify(state.warnings),
        edits: JSON.stringify(edits),
      };
      const summary = metadata(job, row, state.bundles);
      const args = [row.revision, row.savedAt, row.signature, row.bundles, row.warnings, row.edits, job.id];
      // 이력이 없는 경우에만 생성한다. 삭제된 초안을 오래된 탭에서 다시 생성할 수 없다.
      const result = revision
        ? db
            .prepare('UPDATE draft_checkpoints SET revision=?,saved_at=?,signature=?,bundles=?,warnings=?,edits=? WHERE job_id=? AND revision=?')
            .run(...args, revision)
        : db
            .prepare(
              'INSERT INTO draft_checkpoints(revision,saved_at,signature,bundles,warnings,edits,job_id) VALUES(?,?,?,?,?,?,?) ON CONFLICT(job_id) DO NOTHING',
            )
            .run(...args);
      if (!result.changes) return c.json(conflict, 409);
      state.revision = row.revision;
      state.edits = edits;
      return c.json(summary);
    });
    app.post('/:jobId/restore', (c) => {
      const job = repo.get(c.req.param('jobId'));
      const row = job && checkpoint(job.id);
      if (!job || !row) return c.json({ error: '임시 저장한 초안이 없습니다.' }, 404);
      const { revision, signature } = row;
      const edits: Record<string, string> = JSON.parse(row.edits);
      const restored = preview({ jobId: job.id, signature, revision, edits, bundles: JSON.parse(row.bundles), warnings: JSON.parse(row.warnings) });
      return c.json({ preview: restored, edits, revision, stale: materials(ctx, job).signature !== signature } satisfies RestoredDraft);
    });
    app.delete('/:jobId/checkpoint/:revision', (c) => {
      const { jobId, revision } = c.req.param();
      if (!discard(jobId, revision)) return c.json(conflict, 409);
      return c.body(null, 204);
    });
    app.get('/:jobId/changes', (c) => {
      const job = repo.get(c.req.param('jobId'));
      if (!job) return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
      const rows = db.prepare('SELECT resume_id AS id, kind, refs, questions FROM document_sources WHERE job_id=?').all(job.id) as unknown as StoredSource[];
      if (!rows.length) return c.json([]);
      const { fingerprints } = materials(ctx, job);
      const result: SourceChange[] = [];
      for (const row of rows) {
        if (!repo.jobTargetForDocument(row.id, job.id)) continue;
        const refs: Reference[] = JSON.parse(row.refs);
        const changes = refs.filter((r) => fingerprints.get(r.id) !== r.hash).map((r) => r.name);
        const questions: EssayQuestion[] = JSON.parse(row.questions);
        if (changes.length) result.push({ id: row.id, kind: row.kind, changes, questions });
      }
      return c.json(result);
    });
    app.post('/:jobId/preview', async (c) => {
      const parsed = draftRequest.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: '서류 종류, 문항과 글자 수 또는 모델 설정을 확인해 주세요.' }, 400);
      const job = repo.get(c.req.param('jobId'));
      if (!job) return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
      const { primaryOnly, kinds, providerId, model } = parsed.data;
      if (ctx.agentMode && (providerId || model)) return c.json({ error: '외부 에이전트를 연결하세요.' }, 410);
      if (primaryOnly) {
        if (kinds.length !== 1 || kinds[0] !== 'resume' || providerId || model)
          return c.json({ error: '자동 생성은 포트폴리오의 기록으로 이력서 한 건만 만듭니다.' }, 400);
        if (hasResumeOrDraft(job.id)) return c.json({ skipped: exists });
      }
      const material = materials(ctx, job);
      const { bundles, warnings, matched } = makeDrafts(job, parsed.data, material, store.defaultDocumentType());
      if (primaryOnly && (!matched || !bundles.length)) return c.json({ skipped: noMatch });
      if (!bundles.length)
        return c.json(
          {
            error: material.graph.items.length
              ? '이 공고에 맞는 기록을 찾지 못했습니다. 공고 요건과 관련 경력을 확인해 주세요.'
              : '쓸 수 있는 경력 기록이 없습니다. 포트폴리오에 회사나 프로젝트를 먼저 추가해 주세요.',
          },
          422,
        );
      if (parsed.data.providerId) {
        try {
          const message = await rewrite(ctx, job, parsed.data, bundles, c.req.raw.signal);
          if (message) warnings.push(message);
        } catch {
          warnings.push('AI 응답을 사용할 수 없어 경력 기록으로 초안을 구성했습니다.');
        }
      }
      return c.json(preview({ jobId: job.id, signature: material.signature, bundles, warnings, matched, primaryOnly }));
    });
    app.delete('/:jobId/preview/:token', (c) => {
      const { jobId, token } = c.req.param();
      if (pending.get(token)?.jobId === jobId) pending.delete(token);
      return c.body(null, 204);
    });
    app.post('/:jobId/inspect', async (c) => {
      c.header('Cache-Control', 'private, no-store');
      const parsed = inspectRequest.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: '문서 종류와 수정한 문장, 모델 설정을 확인하세요.' }, 400);
      const { token, kind, providerId, model, revision } = parsed.data;
      if (ctx.agentMode && (providerId || model)) return c.json({ error: '외부 에이전트를 연결하세요.' }, 410);
      const state = pending.get(token);
      const job = repo.get(c.req.param('jobId'));
      if (!job || !state || state.jobId !== job.id) return c.json({ expired: true, error: '만료된 초안입니다. 공고에서 다시 열어 주세요.' }, 409);
      if (revision && state.revision !== revision) return c.json(conflict, 409);
      const edits = parsed.data.edits ?? state.edits ?? {};
      const problem = editProblem(
        state.bundles.map((b) => b.doc),
        edits,
      );
      if (problem) return c.json({ error: problem }, 400);
      const documents = state.bundles.map(({ doc }) => draftWithEdits(doc, edits));
      const selected = documents.find((d) => d.kind === kind);
      if (!selected) return c.json({ error: '초안에 포함된 서류를 선택하세요.' }, 400);
      const review = inspectDraft(selected, documents, job);
      if (!providerId) return c.json({ review });
      if (materials(ctx, job).signature !== state.signature)
        return c.json({ error: '공고 또는 경력이 바뀌었습니다. 최신 기록으로 초안을 다시 만들어 주세요.' }, 409);
      try {
        const suggestions = await consult(selected, job, ctx.ai, { providerId, model, signal: c.req.raw.signal });
        if (pending.get(token) !== state || !repo.get(job.id)) return c.json(conflict, 409);
        return c.json({ review, ai: { source: review.source, requiredCount: review.requiredCount, findings: suggestions } });
      } catch (error) {
        if (error instanceof ReviewInputError)
          return c.json({ review, warning: 'AI가 검토할 본문이 비어 있거나 근거를 포함한 분량이 한도를 넘었습니다. 기본 검토 결과를 표시합니다.' });
        return c.json({ review, warning: 'AI 검토를 마치지 못해 기본 검토 결과만 표시합니다. 선택한 모델과 연결을 확인하세요.' });
      }
    });
    app.post('/:jobId/save', async (c) => {
      const parsed = saveRequest.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: '수정 내용에 빈 문장이나 너무 긴 문장이 있습니다.' }, 400);
      const { token, revision } = parsed.data;
      const state = pending.get(token);
      const job = repo.get(c.req.param('jobId'));
      if (!job || !state || state.jobId !== job.id)
        return c.json({ expired: true, error: '만료되었거나 이미 저장한 초안입니다. 연결된 문서를 확인해 주세요.' }, 409);
      if (revision && revision !== state.revision) return c.json(conflict, 409);
      const edits = parsed.data.edits ?? finalEdits.safeParse(state.edits ?? {}).data;
      if (!edits) return c.json({ error: '임시 저장한 문장의 길이나 빈 내용을 확인해 주세요.' }, 400);
      if (materials(ctx, job).signature !== state.signature)
        return c.json({ error: '공고 또는 경력이 바뀌었습니다. 최신 기록으로 초안을 다시 만들어 주세요.' }, 409);
      const problem = editProblem(
        state.bundles.map((b) => b.doc),
        edits,
      );
      if (problem) return c.json({ error: problem }, 400);
      const bundles = state.bundles.map((b) => ({ ...b, doc: draftWithEdits(b.doc, edits) }));
      for (const { doc } of bundles) {
        const error = validateResume(doc.data) ?? essayIssues(doc)[0];
        if (error) return c.json({ error }, 400);
      }
      const ids: string[] = [];
      db.exec('BEGIN IMMEDIATE');
      try {
        // 새 공고 등록과 동시에 생성하는 경우 이미 연결한 서류와 다른 탭의 작업을 보호한다.
        if (state.primaryOnly || parsed.data.primaryOnly) {
          if (hasResumeOrDraft(job.id)) {
            db.exec('ROLLBACK');
            return c.json({ error: exists }, 409);
          }
          if (!state.matched || bundles.length !== 1 || bundles[0]?.doc.kind !== 'resume') {
            db.exec('ROLLBACK');
            return c.json({ error: noMatch }, 422);
          }
        }
        if (state.revision && !discard(job.id, state.revision)) {
          db.exec('ROLLBACK');
          return c.json(conflict, 409);
        }
        for (const { doc, refs, questions } of bundles) {
          store.addDocumentType(doc.documentType);
          const { id } = store.createResume(doc.title, doc.data, doc.documentType);
          if (doc.kind === 'resume' && !repo.resumeForJob(job.id)) repo.linkResume(job.id, id);
          else repo.attachDocument(job.id, id);
          db.prepare('INSERT INTO document_sources(resume_id,job_id,kind,refs,questions) VALUES(?,?,?,?,?)').run(
            id,
            job.id,
            doc.kind,
            JSON.stringify(refs),
            JSON.stringify(questions),
          );
          ids.push(id);
        }
        db.exec('COMMIT');
      } catch {
        db.exec('ROLLBACK');
        return c.json({ error: '문서를 저장하지 못했습니다. 다시 시도해 주세요.' }, 500);
      }
      pending.delete(token);
      for (const id of ids) ctx.publish?.('document.created', { id });
      return c.json({ ids }, 201);
    });
    return app;
  },
};
