import type { DatabaseSync } from 'node:sqlite';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { jobResume } from '../../shared/job.js';
import type { ResumeRecord } from '../../shared/resume.js';
import type { AppContext } from '../context.js';
import { PdfUnavailableError } from '../pdf.js';
import { render, ReviewLimit } from '../preparation/review.js';
import type { JobsRepo } from './repo.js';

// 편집본을 수정한 직후에는 예전에 업로드한 PDF가 남아 있을 수 있다.
// 원본 PDF는 공고에 처음 연결하거나 새로 업로드할 때만 복사한다.
function capture(where: string, mode: 'link' | 'editor' | 'pdf' | 'manual') {
  const source = mode === 'manual' ? '(SELECT ? AS application_id, ? AS resume_id, 0 AS is_primary)' : 'application_sources';
  // 연결이 끊긴 동안 PDF만 교체된 경우에도 보관한다. 예전 PDF가 그대로라면 새 편집본을 가리지 않는다.
  const freshPdf = `p.content IS NOT NULL AND p.content IS NOT (
    SELECT content FROM application_versions WHERE application_id=s.application_id AND resume_id=r.id AND content IS NOT NULL
    ORDER BY version DESC LIMIT 1
  )`;
  const linked = mode === 'link' || mode === 'manual';
  const content = linked ? `CASE WHEN ${freshPdf} THEN p.content END` : mode === 'pdf' ? 'p.content' : 'NULL';
  return `INSERT INTO application_versions (application_id,version,resume_id,title,document_type,data,updated_at,created_at,content)
    SELECT s.application_id,
      COALESCE((SELECT MAX(version) FROM application_versions WHERE application_id=s.application_id),0)
        + ROW_NUMBER() OVER (PARTITION BY s.application_id ORDER BY s.is_primary,r.updated_at,r.id),
      r.id,r.title,r.document_type,r.data,r.updated_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'),${content}
    FROM ${source} s JOIN resumes r ON r.id=s.resume_id
    LEFT JOIN submission_pdfs p ON p.resume_id=r.id
    LEFT JOIN application_versions prev ON prev.application_id=s.application_id AND prev.version=(
      SELECT MAX(version) FROM application_versions WHERE application_id=s.application_id AND resume_id=r.id
    )
    WHERE (${where}) AND (prev.version IS NULL OR prev.title<>r.title OR prev.data<>r.data
      ${linked ? `OR (${freshPdf})` : `OR prev.content IS NOT ${content}`})`;
}

export function migrateApplicationVersions(db: DatabaseSync) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='application_submissions'").get()) return;
  // 원본이나 공고가 사라져도 버전은 지원 기록에 남긴다. 모든 저장 경로에서 원본과 같은 트랜잭션을 사용한다.
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS application_versions (
        application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
        version INTEGER NOT NULL, resume_id TEXT NOT NULL, title TEXT NOT NULL, document_type TEXT NOT NULL,
        data TEXT NOT NULL, updated_at TEXT NOT NULL, created_at TEXT NOT NULL, content BLOB,
        PRIMARY KEY(application_id,version)
      );
      CREATE INDEX IF NOT EXISTS application_versions_source ON application_versions(application_id,resume_id,version);
      CREATE TABLE IF NOT EXISTS application_submissions (
        application_id TEXT PRIMARY KEY, version INTEGER NOT NULL,
        FOREIGN KEY(application_id,version) REFERENCES application_versions(application_id,version) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS application_version_pdfs (
        application_id TEXT NOT NULL, version INTEGER NOT NULL, content BLOB NOT NULL,
        PRIMARY KEY(application_id,version),
        FOREIGN KEY(application_id,version) REFERENCES application_versions(application_id,version) ON DELETE CASCADE
      );
      DROP VIEW IF EXISTS application_sources;
      CREATE VIEW application_sources AS
        SELECT application_id,resume_id,MAX(is_primary) AS is_primary FROM (
          SELECT id AS application_id,resume_id,1 AS is_primary FROM applications WHERE resume_id IS NOT NULL
          UNION ALL
          SELECT a.id,j.resume_id,1 FROM applications a JOIN job_resumes j ON a.job_id=j.job_id
          UNION ALL
          SELECT a.id,j.resume_id,0 FROM applications a JOIN job_documents j ON a.job_id=j.job_id
          JOIN (SELECT id, document_type, lower(replace(replace(trim(document_type),'É','e'),'é','e')) AS normalized FROM resumes) r
            ON r.id=j.resume_id
          WHERE r.document_type=(SELECT name FROM default_document_type WHERE id=1)
             OR trim(r.document_type) LIKE '%이력서'
             OR r.normalized IN ('resume','cv')
             OR r.normalized GLOB '*[^a-z0-9_]resume'
             OR r.normalized GLOB '*[^a-z0-9_]cv'
        ) GROUP BY application_id,resume_id;
      ${capture('prev.version IS NULL', 'link')};
      CREATE TRIGGER IF NOT EXISTS application_initial AFTER INSERT ON applications
        BEGIN ${capture('s.application_id=NEW.id', 'link')}; END;
      CREATE TRIGGER IF NOT EXISTS application_resume AFTER UPDATE OF resume_id ON applications
        WHEN NEW.resume_id IS NOT NULL AND OLD.resume_id IS NOT NEW.resume_id
        BEGIN ${capture('s.application_id=NEW.id AND s.resume_id=NEW.resume_id', 'link')}; END;
      CREATE TRIGGER IF NOT EXISTS application_type AFTER UPDATE OF document_type ON resumes
        WHEN OLD.document_type<>NEW.document_type AND OLD.data=NEW.data AND OLD.title=NEW.title
        BEGIN ${capture('s.resume_id=NEW.id', 'link')}; END;
      CREATE TRIGGER IF NOT EXISTS application_editor AFTER UPDATE OF data,title ON resumes
        WHEN OLD.data<>NEW.data OR OLD.title<>NEW.title
        BEGIN ${capture('s.resume_id=NEW.id', 'editor')}; END;
      CREATE TRIGGER IF NOT EXISTS application_pdf AFTER INSERT ON submission_pdfs
        BEGIN ${capture('s.resume_id=NEW.resume_id', 'pdf')}; END;
      CREATE TRIGGER IF NOT EXISTS application_pdf_replace AFTER UPDATE OF content ON submission_pdfs
        WHEN OLD.content IS NOT NEW.content
        BEGIN ${capture('s.resume_id=NEW.resume_id', 'pdf')}; END;
      ${['INSERT ON job_documents', 'INSERT ON job_resumes', 'UPDATE OF resume_id ON job_resumes']
        .map(
          (event, index) => `CREATE TRIGGER IF NOT EXISTS application_link_${index} AFTER ${event}
          BEGIN ${capture('s.resume_id=NEW.resume_id AND s.application_id IN (SELECT id FROM applications WHERE job_id=NEW.job_id)', 'link')}; END;`,
        )
        .join('\n')}
    `);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function registerApplicationVersions(apps: Hono, ctx: AppContext, repo: JobsRepo) {
  const { db } = ctx;
  const missing = { error: '지원 기록을 찾을 수 없습니다.' };
  const unavailable = { error: '해당 버전의 이력서를 찾을 수 없습니다.' };
  const versions = (id: string) =>
    db
      .prepare(`SELECT version,resume_id AS resumeId,title,document_type AS documentType,created_at AS createdAt,
        content IS NOT NULL AS hasSubmissionPdf FROM application_versions WHERE application_id=? ORDER BY version`)
      .all(id)
      .map((row) => ({ ...row, hasSubmissionPdf: !!row.hasSubmissionPdf }));
  const detail = (id: string) => {
    const application = repo.getApplication(id);
    if (!application) return null;
    const linkedResumeIds = db
      .prepare('SELECT resume_id FROM application_sources WHERE application_id=?')
      .all(id)
      .map((row) => row.resume_id);
    return { ...application, linkedResumeIds, versions: versions(id) };
  };

  apps.get('/:id', (c) => {
    const result = detail(c.req.param('id'));
    return result ? c.json(result) : c.json(missing, 404);
  });
  apps.get('/:id/versions', (c) => {
    const id = c.req.param('id');
    return repo.getApplication(id) ? c.json(versions(id)) : c.json(missing, 404);
  });
  // 공고가 없는 이전 지원 기록에도 보관함에서 고른 시점의 자료를 한 번만 복사할 수 있다.
  apps.post('/:id/versions', async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => null);
    if (!repo.getApplication(id)) return c.json(missing, 404);
    const doc = typeof body?.resumeId === 'string' ? ctx.store.getResume(body.resumeId) : null;
    if (!doc || !jobResume([doc], null, ctx.store.defaultDocumentType())) return c.json({ error: '보관할 이력서를 선택해 주세요.' }, 400);
    if (db.prepare('SELECT 1 FROM application_sources WHERE application_id=? AND resume_id=?').get(id, doc.id))
      return c.json({ error: '이미 연결된 이력서입니다. 수정해 저장하면 새 버전이 추가됩니다.' }, 409);
    const saved = db.prepare(capture('1', 'manual')).run(id, doc.id);
    if (!saved.changes) return c.json({ error: '이미 같은 내용이 보관돼 있습니다.' }, 409);
    ctx.publish?.('application.updated', { id });
    return c.json(detail(id), 201);
  });

  function record(id: string, version: string): ResumeRecord | null {
    if (!/^[1-9]\d{0,9}$/.test(version)) return null;
    const row = db
      .prepare(
        'SELECT resume_id AS id,title,document_type AS documentType,data,updated_at AS updatedAt FROM application_versions WHERE application_id=? AND version=?',
      )
      .get(id, Number(version)) as (Omit<ResumeRecord, 'data'> & { data: string }) | undefined;
    return row ? { ...row, data: JSON.parse(row.data) } : null;
  }
  apps.get('/:id/versions/:version', (c) => {
    const saved = record(c.req.param('id'), c.req.param('version'));
    return saved ? c.json(saved) : c.json(unavailable, 404);
  });
  // 업로드 원본은 편집본과 내용이 다를 수 있다. 편집본은 처음 내려받거나 제출본으로
  // 표시한 시점의 PDF를 고정하고, 원본 중복 검사에 쓰는 content와 분리한다.
  async function versionPdf(id: string, version: number) {
    const bytes = () =>
      db
        .prepare(`SELECT COALESCE(v.content,p.content) AS content
      FROM application_versions v LEFT JOIN application_version_pdfs p USING(application_id,version)
      WHERE v.application_id=? AND v.version=?`)
        .get(id, version)?.content as Uint8Array | null | undefined;
    const existing = bytes();
    if (existing !== null) return existing;
    const saved = record(id, String(version));
    if (!saved) return;
    const rendered = await render(ctx, saved);
    // 렌더링 중 삭제되면 저장하지 않는다. 다른 요청이 먼저 만든 PDF가 있으면 그대로 돌려준다.
    db.prepare(`INSERT INTO application_version_pdfs(application_id,version,content)
      SELECT application_id,version,? FROM application_versions WHERE application_id=? AND version=?
      ON CONFLICT(application_id,version) DO NOTHING`).run(rendered, id, version);
    return bytes();
  }
  function pdfFailure(c: Context, e: unknown) {
    if (e instanceof PdfUnavailableError) return c.json({ error: e.message }, 503);
    if (e instanceof ReviewLimit) return c.json({ error: e.message }, 422);
    return c.json({ error: 'PDF를 만들지 못했습니다.' }, 500);
  }
  apps.get('/:id/versions/:version/pdf', async (c) => {
    const { id, version } = c.req.param();
    if (!/^[1-9]\d{0,9}$/.test(version)) return c.json(unavailable, 404);
    try {
      const content = await versionPdf(id, Number(version));
      if (!content) return c.json(unavailable, 404);
      return c.body(new Uint8Array(content), 200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="resume-v${version}.pdf"`,
        'Cache-Control': 'private, no-store',
      });
    } catch (e) {
      return pdfFailure(c, e);
    }
  });

  const versionNumber = z.int().positive().max(9999999999).nullable();
  const submission = z.strictObject({
    version: versionNumber,
    previousVersion: versionNumber,
    expectedUpdatedAt: z.string().min(1),
    appliedAt: z.iso.date().nullable().optional(),
  });
  apps.put('/:id/submission', async (c) => {
    const id = c.req.param('id');
    const parsed = submission.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: '이력서 버전과 지원일을 확인해 주세요.' }, 400);
    const { version, previousVersion, expectedUpdatedAt, appliedAt } = parsed.data;
    const conflict = { error: '지원 기록이 변경됐습니다. 새로고침 후 다시 확인해 주세요.' };
    const current = repo.getApplication(id);
    if (!current) return c.json(missing, 404);
    if (current.submittedVersion !== previousVersion || current.updatedAt !== expectedUpdatedAt) return c.json(conflict, 409);
    if (version === previousVersion) return c.json(detail(id));
    if (version !== null) {
      try {
        if (!(await versionPdf(id, version))) return c.json(unavailable, 404);
      } catch (e) {
        return pdfFailure(c, e);
      }
    }
    // PDF 생성 도중 변경된 면접 단계나 메모를 덮어쓰지 않는다.
    db.exec('BEGIN IMMEDIATE');
    try {
      const latest = repo.getApplication(id);
      if (!latest || latest.submittedVersion !== previousVersion || latest.updatedAt !== expectedUpdatedAt) {
        db.exec('ROLLBACK');
        return latest ? c.json(conflict, 409) : c.json(missing, 404);
      }
      if (version === null) {
        db.prepare('DELETE FROM application_submissions WHERE application_id=?').run(id);
      } else {
        db.prepare(`INSERT INTO application_submissions(application_id,version) VALUES(?,?)
          ON CONFLICT(application_id) DO UPDATE SET version=excluded.version`).run(id, version);
      }
      repo.updateApplication(id, {
        status: version !== null && latest.status === '지원 예정' ? '서류 제출' : latest.status,
        appliedAt: version === null || appliedAt === undefined ? latest.appliedAt : appliedAt,
      });
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    ctx.publish?.('application.updated', { id });
    return c.json(detail(id));
  });
}
