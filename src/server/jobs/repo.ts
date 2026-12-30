// jobs, applications 테이블 접근.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { ApplicationStatus, JobCover, JobPosting } from '../../shared/job.js';
import type { ResumeRecord } from '../../shared/resume.js';
import { migrateApplicationVersions } from './applicationVersions.js';
import { sampleResume } from '../../shared/sample.js';

export { APPLICATION_STATUSES, type ApplicationStatus } from '../../shared/job.js';

export interface Application {
  id: string;
  jobId: string | null;
  company: string;
  title: string;
  status: ApplicationStatus;
  /** YYYY-MM-DD */
  appliedAt: string | null;
  submittedVersion: number | null;
  nextStep: string;
  note: string;
  resumeId: string | null;
  createdAt: string;
  updatedAt: string;
}

export function migrateJobs(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      source_id TEXT,
      url TEXT,
      url_key TEXT,
      company TEXT NOT NULL,
      title TEXT NOT NULL,
      location TEXT,
      experience TEXT,
      description TEXT NOT NULL DEFAULT '',
      fit_score INTEGER,
      status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'saved', 'hidden')),
      dedupe_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (source, source_id)
    );
    CREATE INDEX IF NOT EXISTS jobs_dedupe_key ON jobs (dedupe_key);
    CREATE TABLE IF NOT EXISTS job_covers (
      job_id TEXT PRIMARY KEY NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      revision TEXT NOT NULL,
      sequence INTEGER NOT NULL UNIQUE,
      kind TEXT NOT NULL CHECK (kind IN ('posting', 'company')),
      source_url TEXT,
      thumb BLOB NOT NULL,
      wide BLOB NOT NULL,
      full_image BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS job_company_name ON jobs(TRIM(company)) WHERE status <> 'hidden';
    CREATE TABLE IF NOT EXISTS job_resumes (
      job_id TEXT PRIMARY KEY NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      resume_id TEXT UNIQUE NOT NULL REFERENCES resumes(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS job_documents (
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      resume_id TEXT NOT NULL REFERENCES resumes(id) ON DELETE CASCADE,
      PRIMARY KEY (job_id, resume_id)
    );
    CREATE INDEX IF NOT EXISTS job_documents_resume ON job_documents (resume_id);
    CREATE TABLE IF NOT EXISTS job_insights (
      job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      fingerprint TEXT NOT NULL, analysis TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS job_reviews (
      job_id TEXT PRIMARY KEY NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      revision TEXT NOT NULL,
      question TEXT,
      requested_at TEXT,
      answer TEXT,
      basis TEXT
    );
    CREATE TABLE IF NOT EXISTS applications (
      id TEXT PRIMARY KEY,
      job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
      company TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      applied_at TEXT,
      next_step TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      resume_id TEXT REFERENCES resumes(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS applications_job ON applications (job_id);
  `);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('jobs') WHERE name = 'url_key'").get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('ALTER TABLE jobs ADD COLUMN url_key TEXT');
      const rows = db.prepare('SELECT id, url FROM jobs WHERE url IS NOT NULL').all() as { id: string; url: string }[];
      const update = db.prepare('UPDATE jobs SET url_key = ? WHERE id = ?');
      for (const row of rows) update.run(postingUrlKey(row.url), row.id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  db.exec('CREATE INDEX IF NOT EXISTS jobs_url_key ON jobs (url_key)');
  migrateApplicationVersions(db);
}

/** 회사명+공고명 중복 판별 키. "(주)", "주식회사", 공백, 기호를 지운다. based on chaeyong-ops normalizeTextKey, MIT. */
export function dedupeKey(company: string, title: string): string {
  const norm = (s: string) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/\(주\)|㈜|주식회사|\(유\)|유한회사|\binc\.?|\bcorp\.?|\bco\.,?\s*ltd\.?|\bltd\.?/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, '');
  return `${norm(company)}|${norm(title)}`;
}

/** Ignore common tracking parameters and ordinary anchors while keeping job IDs and hash routes. */
function postingUrlKey(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(utm_.*|fbclid|gclid|msclkid)$/i.test(key)) parsed.searchParams.delete(key);
    }
    parsed.searchParams.sort();
    if (!/^#(?:!?\/|\?|[^=]+=)/.test(parsed.hash)) parsed.hash = '';
    parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return parsed.toString();
  } catch {
    return null;
  }
}

// 공고 목록과 상세 응답에는 이미지 식별 정보만 담는다.
const coverFields = 'cover.job_id AS cover_job_id, cover.revision AS cover_revision, cover.kind AS cover_kind, cover.source_url AS cover_source_url';
// 직접 올린 이미지를 우선하고, 같은 프로필에서 회사 이름이 완전히 일치하면 최근 회사 사진만 빌린다.
const jobsWithCovers = `jobs LEFT JOIN job_covers cover ON cover.job_id=COALESCE(
  (SELECT job_id FROM job_covers WHERE job_id=jobs.id),
  CASE WHEN jobs.status <> 'hidden' AND TRIM(jobs.company) NOT IN ('', '회사 미상') THEN (
    SELECT photo.job_id FROM jobs sibling JOIN job_covers photo ON photo.job_id=sibling.id
    WHERE TRIM(sibling.company)=TRIM(jobs.company) AND sibling.status <> 'hidden' AND photo.kind='company'
    ORDER BY photo.sequence DESC LIMIT 1
  ) END
)`;

interface JobRow {
  cover_job_id?: string | null;
  cover_revision?: string | null;
  cover_kind?: JobCover['kind'] | null;
  cover_source_url?: string | null;
  id: string;
  source: string;
  source_id: string | null;
  url: string | null;
  company: string;
  title: string;
  location: string | null;
  experience: string | null;
  description: string;
  fit_score: number | null;
  status: JobPosting['status'];
  created_at: string;
  updated_at: string;
}

function jobImage(r: JobRow): Pick<JobPosting, 'cover' | 'companyCover'> {
  if (!r.cover_job_id || !r.cover_revision || !r.cover_kind) return {};
  const cover: JobCover = { revision: r.cover_revision, kind: r.cover_kind, ...(r.cover_source_url ? { sourceUrl: r.cover_source_url } : {}) };
  return r.cover_job_id === r.id ? { cover } : { companyCover: { ...cover, jobId: r.cover_job_id } };
}

const toJob = (r: JobRow): JobPosting => ({
  ...jobImage(r),
  id: r.id,
  source: r.source,
  sourceId: r.source_id,
  url: r.url,
  company: r.company,
  title: r.title,
  location: r.location,
  experience: r.experience,
  description: r.description,
  fitScore: r.fit_score,
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const appFields = 'a.*, (SELECT version FROM application_submissions WHERE application_id=a.id) AS submitted_version';

interface AppRow {
  id: string;
  job_id: string | null;
  company: string;
  title: string;
  status: ApplicationStatus;
  applied_at: string | null;
  submitted_version: number | null;
  next_step: string;
  note: string;
  resume_id: string | null;
  created_at: string;
  updated_at: string;
}

const toApp = (r: AppRow): Application => ({
  id: r.id,
  jobId: r.job_id,
  company: r.company,
  title: r.title,
  status: r.status,
  appliedAt: r.applied_at,
  submittedVersion: r.submitted_version,
  nextStep: r.next_step,
  note: r.note,
  resumeId: r.resume_id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export type NewJob = Pick<JobPosting, 'source' | 'sourceId' | 'url' | 'company' | 'title' | 'location' | 'experience' | 'description'> & {
  fitScore: number | null;
};

export type InsertOutcome = { kind: 'added'; job: JobPosting } | { kind: 'duplicate'; existing: JobPosting };
export type JobPatch = Partial<Pick<JobPosting, 'company' | 'title' | 'url' | 'location' | 'experience' | 'description' | 'status' | 'fitScore'>>;
type JobListItem = JobPosting & { documentCount: number; applicationId: string | null };

export class JobsRepo {
  constructor(private readonly db: DatabaseSync) {}

  // ---- jobs ----

  get(id: string): JobPosting | null {
    const row = this.db.prepare(`SELECT jobs.*, ${coverFields} FROM ${jobsWithCovers} WHERE jobs.id = ?`).get(id) as JobRow | undefined;
    return row ? toJob(row) : null;
  }

  generalResumeId(documentType: string): string | null {
    const row = this.db
      .prepare(`
        SELECT id FROM resumes
        WHERE document_type = ? AND data <> ?
          AND NOT EXISTS (SELECT 1 FROM job_resumes WHERE resume_id = resumes.id)
          AND NOT EXISTS (SELECT 1 FROM job_documents WHERE resume_id = resumes.id)
        ORDER BY updated_at DESC, id LIMIT 1
      `)
      .get(documentType, JSON.stringify(sampleResume)) as { id: string } | undefined;
    return row?.id ?? null;
  }

  resumeForJob(jobId: string): string | null {
    const row = this.db.prepare('SELECT resume_id FROM job_resumes WHERE job_id = ?').get(jobId) as { resume_id: string } | undefined;
    return row?.resume_id ?? null;
  }

  jobForResume(resumeId: string): string | null {
    const row = this.db.prepare('SELECT job_id FROM job_resumes WHERE resume_id = ?').get(resumeId) as { job_id: string } | undefined;
    return row?.job_id ?? null;
  }

  linkResume(jobId: string, resumeId: string): void {
    this.db.prepare('INSERT INTO job_resumes (job_id, resume_id) VALUES (?, ?)').run(jobId, resumeId);
  }

  /** 지정한 공고에 연결된 문서인지 확인하고, 공고를 지정하지 않으면 연결에서 추정한다. */
  jobTargetForDocument(resumeId: string, selectedJobId?: string): string | null {
    if (selectedJobId !== undefined) {
      const link = this.db
        .prepare(`
          SELECT 1 FROM job_resumes WHERE job_id = ? AND resume_id = ?
          UNION ALL
          SELECT 1 FROM job_documents WHERE job_id = ? AND resume_id = ?
          LIMIT 1
        `)
        .get(selectedJobId, resumeId, selectedJobId, resumeId);
      return link ? selectedJobId : null;
    }
    const primary = this.jobForResume(resumeId);
    if (primary) return primary;
    const attached = this.db.prepare('SELECT job_id FROM job_documents WHERE resume_id = ? LIMIT 2').all(resumeId) as { job_id: string }[];
    return attached.length === 1 ? attached[0]!.job_id : null;
  }

  linkedToMultipleJobs(resumeId: string): boolean {
    const rows = this.db
      .prepare('SELECT job_id FROM job_resumes WHERE resume_id = ? UNION SELECT job_id FROM job_documents WHERE resume_id = ? LIMIT 2')
      .all(resumeId, resumeId);
    return rows.length === 2;
  }

  documentsForJob(jobId: string): Omit<ResumeRecord, 'data'>[] {
    return this.db
      .prepare(`
        SELECT r.id, r.title, r.document_type AS documentType, r.updated_at AS updatedAt
        FROM resumes r
        WHERE r.id IN (SELECT resume_id FROM job_documents WHERE job_id = ? UNION SELECT resume_id FROM job_resumes WHERE job_id = ?)
        ORDER BY r.id = (SELECT resume_id FROM job_resumes WHERE job_id = ?) DESC, r.updated_at DESC, r.id
      `)
      .all(jobId, jobId, jobId) as unknown as Omit<ResumeRecord, 'data'>[];
  }

  attachDocument(jobId: string, resumeId: string): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO job_documents (job_id, resume_id) VALUES (?, ?)').run(jobId, resumeId).changes !== 0;
  }

  setPrimaryDocument(jobId: string, resumeId: string): 'linked' | 'unchanged' | 'conflict' {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const owner = this.jobForResume(resumeId);
      if (owner) {
        this.db.exec('COMMIT');
        return owner === jobId ? 'unchanged' : 'conflict';
      }
      const previous = this.resumeForJob(jobId);
      if (previous) this.attachDocument(jobId, previous);
      this.db
        .prepare('INSERT INTO job_resumes (job_id, resume_id) VALUES (?, ?) ON CONFLICT (job_id) DO UPDATE SET resume_id = excluded.resume_id')
        .run(jobId, resumeId);
      this.db.exec('COMMIT');
      return 'linked';
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  detachDocument(jobId: string, resumeId: string): boolean {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const primary = this.db.prepare('DELETE FROM job_resumes WHERE job_id = ? AND resume_id = ?').run(jobId, resumeId);
      const attachment = this.db.prepare('DELETE FROM job_documents WHERE job_id = ? AND resume_id = ?').run(jobId, resumeId);
      this.db.exec('COMMIT');
      return primary.changes !== 0 || attachment.changes !== 0;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  list(filter: { status?: JobPosting['status'] | 'all' | null; q?: string | null; sort?: 'fit' | 'recent' }): JobListItem[] {
    const where: string[] = [];
    const args: SQLInputValue[] = [];
    if (filter.status && filter.status !== 'all') {
      where.push('status = ?');
      args.push(filter.status);
    } else if (!filter.status) {
      where.push("status != 'hidden'");
    }
    const q = filter.q?.trim();
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      where.push("(company LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR IFNULL(location, '') LIKE ? ESCAPE '\\')");
      args.push(like, like, like, like);
    }
    const order = filter.sort === 'fit' ? 'fit_score IS NULL, fit_score DESC, created_at DESC, jobs.rowid DESC' : 'created_at DESC, jobs.rowid DESC';
    const sql = `SELECT jobs.*, ${coverFields}, (SELECT id FROM applications WHERE job_id=jobs.id LIMIT 1) AS application_id, (SELECT COUNT(*) FROM (
      SELECT resume_id FROM job_resumes WHERE job_id = jobs.id
      UNION
      SELECT resume_id FROM job_documents WHERE job_id = jobs.id
    )) AS document_count FROM ${jobsWithCovers} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order} LIMIT 1000`;
    return (this.db.prepare(sql).all(...args) as unknown as (JobRow & { document_count: number; application_id: string | null })[]).map((row) => ({
      ...toJob(row),
      documentCount: row.document_count,
      applicationId: row.application_id,
    }));
  }

  all(): JobPosting[] {
    return (this.db.prepare('SELECT * FROM jobs').all() as unknown as JobRow[]).map(toJob);
  }

  findBySource(source: string, sourceId: string): JobPosting | null {
    const row = this.db.prepare('SELECT * FROM jobs WHERE source = ? AND source_id = ?').get(source, sourceId) as JobRow | undefined;
    return row ? toJob(row) : null;
  }

  findDuplicate(job: Pick<JobPosting, 'company' | 'title' | 'url'>, exceptId: string | null = null): JobPosting | null {
    const urlKey = postingUrlKey(job.url);
    const match = (urlKey ? this.db.prepare('SELECT * FROM jobs WHERE url_key = ? AND id IS NOT ? ORDER BY rowid LIMIT 1').get(urlKey, exceptId) : undefined) as
      | JobRow
      | undefined;
    if (match) return toJob(match);
    const row = this.db
      .prepare('SELECT * FROM jobs WHERE dedupe_key = ? AND id IS NOT ? AND (? IS NULL OR url_key IS NULL) ORDER BY rowid LIMIT 1')
      .get(dedupeKey(job.company, job.title), exceptId, urlKey) as JobRow | undefined;
    return row ? toJob(row) : null;
  }

  /** Use the source ID or URL when available, with company and title as fallback. */
  insert(job: NewJob): InsertOutcome {
    const existing = (job.sourceId ? this.findBySource(job.source, job.sourceId) : null) ?? this.findDuplicate(job);
    if (existing) return { kind: 'duplicate', existing };
    const id = randomUUID();
    const now = new Date().toISOString();
    const row = this.db
      .prepare(
        `INSERT INTO jobs (id, source, source_id, url, url_key, company, title, location, experience, description, fit_score, status, dedupe_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?) RETURNING *`,
      )
      .get(
        id,
        job.source,
        job.sourceId,
        job.url,
        postingUrlKey(job.url),
        job.company,
        job.title,
        job.location,
        job.experience,
        job.description,
        job.fitScore,
        dedupeKey(job.company, job.title),
        now,
        now,
      ) as unknown as JobRow;
    return { kind: 'added', job: toJob(row) };
  }

  /** 목록으로 등록한 원티드 공고의 본문만 보충한다. 이미 입력된 본문은 보존한다. */
  fillWantedDescription(sourceId: string, company: string, title: string, description: string): boolean {
    const result = this.db
      .prepare(`
        UPDATE jobs SET description = ?, updated_at = ?, fit_score = NULL
        WHERE source = 'wanted' AND source_id = ? AND company = ? AND title = ? AND description = ''
      `)
      .run(description, new Date().toISOString(), sourceId, company, title);
    return result.changes === 1;
  }

  update(id: string, patch: JobPatch): JobPosting | null {
    if (patch.fitScore !== undefined && Object.keys(patch).length === 1) {
      this.setScore(id, patch.fitScore);
      return this.get(id);
    }
    const sets: string[] = [];
    const args: SQLInputValue[] = [];
    for (const [key, column] of Object.entries({
      company: 'company',
      title: 'title',
      url: 'url',
      location: 'location',
      experience: 'experience',
      status: 'status',
      description: 'description',
      fitScore: 'fit_score',
    }) as [keyof JobPatch, string][]) {
      const value = patch[key];
      if (value !== undefined) {
        sets.push(`${column} = ?`);
        args.push(value);
      }
    }
    if (patch.company !== undefined || patch.title !== undefined) {
      const existing = this.get(id);
      if (!existing) return null;
      sets.push('dedupe_key = ?');
      args.push(dedupeKey(patch.company ?? existing.company, patch.title ?? existing.title));
    }
    if (patch.url !== undefined) {
      sets.push('url_key = ?');
      args.push(postingUrlKey(patch.url));
    }
    if (!sets.length) return this.get(id);
    sets.push('updated_at = ?');
    args.push(new Date().toISOString(), id);
    const res = this.db.prepare(`UPDATE jobs SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    return res.changes ? this.get(id) : null;
  }

  /** 점수에 쓰는 대표 이력서의 변경과 연결·해제를 감지한다. 부속 문서의 수정은 제외한다. */
  scoreInputs() {
    return this.db
      .prepare(`
      WITH linked AS (
        SELECT job_id,resume_id,1 AS is_primary FROM job_resumes
        UNION ALL SELECT job_id,resume_id,0 AS is_primary FROM job_documents
      )
      SELECT l.job_id, l.resume_id, l.is_primary, r.document_type, r.updated_at
      FROM linked l JOIN resumes r ON r.id = l.resume_id
      ORDER BY l.job_id, l.is_primary DESC, l.resume_id
    `)
      .all();
  }

  /** 점수만 바꾼다 (updated_at은 그대로). */
  setScore(id: string, score: number | null): void {
    this.db.prepare('UPDATE jobs SET fit_score = ? WHERE id = ?').run(score, id);
  }

  delete(id: string): boolean {
    return this.db.prepare('DELETE FROM jobs WHERE id = ?').run(id).changes > 0;
  }

  // ---- applications ----

  listApplications(): (Application & { versionCount: number })[] {
    const rows = this.db
      .prepare(`SELECT ${appFields}, (SELECT COUNT(*) FROM application_versions WHERE application_id=a.id) AS version_count
      FROM applications a ORDER BY a.updated_at DESC,a.rowid DESC`)
      .all() as unknown as (AppRow & { version_count: number })[];
    return rows.map((row) => ({ ...toApp(row), versionCount: row.version_count }));
  }

  getApplication(id: string): Application | null {
    const row = this.db.prepare(`SELECT ${appFields} FROM applications a WHERE a.id = ?`).get(id) as AppRow | undefined;
    return row ? toApp(row) : null;
  }

  findApplicationByJob(jobId: string): Application | null {
    const row = this.db.prepare(`SELECT ${appFields} FROM applications a WHERE a.job_id = ? LIMIT 1`).get(jobId) as AppRow | undefined;
    return row ? toApp(row) : null;
  }

  createApplication(a: Omit<Application, 'id' | 'submittedVersion' | 'createdAt' | 'updatedAt'>): Application {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO applications (id, job_id, company, title, status, applied_at, next_step, note, resume_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, a.jobId, a.company, a.title, a.status, a.appliedAt, a.nextStep, a.note, a.resumeId, now, now);
    return this.getApplication(id)!;
  }

  updateApplication(id: string, patch: Partial<Omit<Application, 'id' | 'submittedVersion' | 'jobId' | 'createdAt' | 'updatedAt'>>): Application | null {
    const cols: Record<string, string> = {
      company: 'company',
      title: 'title',
      status: 'status',
      appliedAt: 'applied_at',
      nextStep: 'next_step',
      note: 'note',
      resumeId: 'resume_id',
    };
    const sets: string[] = [];
    const args: SQLInputValue[] = [];
    for (const [key, col] of Object.entries(cols)) {
      const v = (patch as Record<string, string | null | undefined>)[key];
      if (v === undefined) continue;
      sets.push(`${col} = ?`);
      args.push(v);
    }
    if (!sets.length) return this.getApplication(id);
    // 같은 밀리초에 연달아 저장해도 제출본 기록의 변경 확인 값이 달라져야 한다.
    sets.push("updated_at = MAX(?, COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'),''))");
    args.push(new Date().toISOString(), id);
    const res = this.db.prepare(`UPDATE applications SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    return res.changes ? this.getApplication(id) : null;
  }

  deleteApplication(id: string): boolean {
    return this.db.prepare('DELETE FROM applications WHERE id = ?').run(id).changes > 0;
  }
}
