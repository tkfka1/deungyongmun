import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { essayIssues, type DraftKind, type EssayQuestion, type SourceChange } from '../../shared/preparation.js';
import { collectItems, validateResume } from '../../shared/resume.js';
import type { FeatureModule } from '../context.js';
import { JobsRepo } from '../jobs/repo.js';
import { draftRequest, makeDrafts, materials, rewrite, type DraftBundle, type Reference } from './drafts.js';

interface Pending {
  jobId: string;
  signature: string;
  bundles: DraftBundle[];
}
interface StoredSource {
  id: string;
  kind: DraftKind;
  refs: string;
  questions: string;
}
const saveRequest = z.object({
  token: z.string().uuid(),
  edits: z.record(z.string().uuid(), z.string().trim().min(1).max(10000)).default({}),
});

export const preparationModule: FeatureModule = {
  name: 'preparation',
  migrate(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS document_sources (
      resume_id TEXT PRIMARY KEY REFERENCES resumes(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, refs TEXT NOT NULL, questions TEXT NOT NULL
    )`);
  },
  routes(ctx) {
    const app = new Hono();
    const { db, store } = ctx;
    const repo = new JobsRepo(db);
    // 프로필별 임시 미리보기. 미확정 초안은 디스크에 남기지 않는다.
    const pending = new Map<string, Pending>();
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
      const material = materials(ctx, job);
      const { bundles, warnings } = makeDrafts(job, parsed.data, material, store.defaultDocumentType());
      if (!bundles.length) return c.json({ error: '쓸 수 있는 경력 기록이 없습니다. 내 경력에 회사나 프로젝트를 먼저 추가해 주세요.' }, 422);
      if (parsed.data.providerId) {
        try {
          const message = await rewrite(ctx, job, parsed.data, bundles, c.req.raw.signal);
          if (message) warnings.push(message);
        } catch {
          warnings.push('AI 응답을 사용할 수 없어 경력 기록으로 초안을 구성했습니다.');
        }
      }
      const token = randomUUID();
      while (pending.size >= 10) pending.delete(pending.keys().next().value!);
      pending.set(token, { jobId: job.id, signature: material.signature, bundles });
      setTimeout(() => pending.delete(token), 30 * 60 * 1000).unref();
      return c.json({ token, documents: bundles.map((b) => b.doc), warnings });
    });
    app.delete('/:jobId/preview/:token', (c) => {
      const { jobId, token } = c.req.param();
      if (pending.get(token)?.jobId === jobId) pending.delete(token);
      return c.body(null, 204);
    });
    app.post('/:jobId/save', async (c) => {
      const parsed = saveRequest.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: '수정 내용에 빈 문장이나 너무 긴 문장이 있습니다.' }, 400);
      const { token, edits } = parsed.data;
      const state = pending.get(token);
      const job = repo.get(c.req.param('jobId'));
      if (!job || !state || state.jobId !== job.id) return c.json({ error: '만료되었거나 이미 저장한 초안입니다. 연결된 문서를 확인해 주세요.' }, 409);
      if (materials(ctx, job).signature !== state.signature)
        return c.json({ error: '공고 또는 경력이 바뀌었습니다. 최신 기록으로 초안을 다시 만들어 주세요.' }, 409);
      const bundles = structuredClone(state.bundles);
      const remaining = new Set(Object.keys(edits));
      for (const { doc } of bundles) {
        for (const [id, item] of collectItems(doc.data)) if (remaining.delete(id)) item.text = edits[id]!;
        const error = validateResume(doc.data) ?? essayIssues(doc)[0];
        if (error) return c.json({ error }, 400);
      }
      if (remaining.size) return c.json({ error: '초안에 없는 문장입니다.' }, 400);
      const ids: string[] = [];
      db.exec('BEGIN IMMEDIATE');
      try {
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
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      pending.delete(token);
      for (const id of ids) ctx.publish?.('document.created', { id });
      return c.json({ ids }, 201);
    });
    return app;
  },
};
