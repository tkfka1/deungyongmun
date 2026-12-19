import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import type { FeatureModule } from '../context.js';
import { JobsRepo } from '../jobs/repo.js';
import { pdfFingerprint, readPdf } from './review.js';

export const archiveModule: FeatureModule = {
  name: 'archives',
  migrate(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS job_archives (
      id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      resume_id TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL,
      origin TEXT NOT NULL, pages INTEGER NOT NULL, extracted TEXT NOT NULL, content BLOB NOT NULL,
      fingerprint TEXT NOT NULL, UNIQUE(job_id,resume_id,fingerprint)
    )`);
  },
  routes(ctx) {
    const { db, store } = ctx;
    const repo = new JobsRepo(db);
    const app = new Hono();
    app.get('/:jobId', (c) => {
      const list = db
        .prepare(`SELECT id,resume_id AS resumeId,title,created_at AS createdAt,origin,pages
        FROM job_archives WHERE job_id=? ORDER BY created_at DESC`)
        .all(c.req.param('jobId'));
      return c.json(list);
    });
    app.post('/:jobId', async (c) => {
      const parsed = z.object({ resumeId: z.string().min(1), fingerprint: z.string().length(64) }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: '먼저 PDF를 검사해 주세요.' }, 400);
      const jobId = c.req.param('jobId');
      const { resumeId, fingerprint } = parsed.data;
      const record = store.getResume(resumeId);
      if (!record || !repo.jobTargetForDocument(resumeId, jobId)) return c.json({ error: '공고에 연결된 문서가 없습니다.' }, 404);
      const pdf = await readPdf(ctx, record).catch(() => null);
      if (!pdf) return c.json({ error: 'PDF를 읽지 못했습니다.' }, 422);
      if (
        pdfFingerprint(pdf) !== fingerprint ||
        store.getResume(resumeId)?.updatedAt !== record.updatedAt ||
        !repo.jobTargetForDocument(resumeId, jobId) ||
        (pdf.origin === 'submission'
          ? !Buffer.from(pdf.content).equals(store.getSubmissionPdf(resumeId)?.content ?? new Uint8Array())
          : store.hasSubmissionPdf(resumeId))
      ) {
        return c.json({ error: '검사 후 문서가 바뀌었습니다. 다시 검사해 주세요.' }, 409);
      }
      const id = randomUUID();
      const saved = db
        .prepare(`INSERT INTO job_archives
        (id,job_id,resume_id,title,created_at,origin,pages,extracted,content,fingerprint) VALUES(?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(job_id,resume_id,fingerprint) DO NOTHING`)
        .run(id, jobId, resumeId, record.title, new Date().toISOString(), pdf.origin, pdf.text.length, JSON.stringify(pdf.text), pdf.content, fingerprint);
      return saved.changes ? c.json({ id }, 201) : c.json({ error: '같은 제출본이 이미 보관되어 있습니다.' }, 409);
    });
    app.get('/:jobId/:id/text', (c) => {
      const { id, jobId } = c.req.param();
      const row = db.prepare('SELECT extracted FROM job_archives WHERE id=? AND job_id=?').get(id, jobId);
      return row ? c.json(JSON.parse(row.extracted as string) as string[]) : c.json({ error: '보관본을 찾을 수 없습니다.' }, 404);
    });
    app.get('/:jobId/:id/pdf', (c) => {
      const { id, jobId } = c.req.param();
      const row = db.prepare('SELECT content FROM job_archives WHERE id=? AND job_id=?').get(id, jobId);
      if (!row) return c.json({ error: '보관본을 찾을 수 없습니다.' }, 404);
      return c.body(row.content as Uint8Array<ArrayBuffer>, 200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="archive-${id}.pdf"`,
      });
    });
    app.delete('/:jobId/:id', (c) => {
      const { id, jobId } = c.req.param();
      db.prepare('DELETE FROM job_archives WHERE id=? AND job_id=?').run(id, jobId);
      return c.body(null, 204);
    });
    return app;
  },
};
