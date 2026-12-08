// 저장소: Node 내장 SQLite. 네이티브 모듈 빌드가 필요 없다.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RESUME_TYPE, type Annotation, type Resume, type ResumeRecord } from '../shared/resume.js';
import { sampleResume } from '../shared/sample.js';

interface ResumeRow {
  id: string;
  title: string;
  data: string;
  updated_at: string;
  document_type: string;
}

interface AnnotationRow {
  id: string;
  resume_id: string;
  item_id: string;
  comment: string;
  created_at: string;
}

const toRecord = (r: ResumeRow): ResumeRecord => ({
  id: r.id,
  title: r.title,
  documentType: r.document_type,
  data: JSON.parse(r.data) as Resume,
  updatedAt: r.updated_at,
});

const toAnnotation = (r: AnnotationRow): Annotation => ({
  id: r.id,
  resumeId: r.resume_id,
  itemId: r.item_id,
  comment: r.comment,
  createdAt: r.created_at,
});

export class Store {
  /** 기능 모듈이 자기 테이블에 쓰는 연결. */
  readonly db: DatabaseSync;

  constructor(readonly path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS resumes (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        document_type TEXT NOT NULL DEFAULT '이력서'
      );
      CREATE TABLE IF NOT EXISTS submission_pdfs (
        resume_id TEXT PRIMARY KEY REFERENCES resumes(id) ON DELETE CASCADE,
        filename TEXT NOT NULL,
        content BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS document_types (name TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS annotations (
        id TEXT PRIMARY KEY,
        resume_id TEXT NOT NULL REFERENCES resumes(id) ON DELETE CASCADE,
        item_id TEXT NOT NULL,
        comment TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        UNIQUE (resume_id, item_id)
      );
    `);
    this.db.exec('CREATE TABLE IF NOT EXISTS default_document_type (id INTEGER PRIMARY KEY CHECK(id = 1), name TEXT NOT NULL)');
    this.db.prepare('INSERT OR IGNORE INTO default_document_type (id, name) VALUES (1, ?)').run(RESUME_TYPE);
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('resumes') WHERE name = 'document_type'").get()) {
      this.db.exec("ALTER TABLE resumes ADD COLUMN document_type TEXT NOT NULL DEFAULT '이력서'");
    }
    this.db.exec(`
      INSERT OR IGNORE INTO document_types (name)
      SELECT DISTINCT document_type FROM resumes
      WHERE document_type <> (SELECT name FROM default_document_type WHERE id = 1)
      ORDER BY document_type
    `);
  }

  defaultDocumentType(): string {
    return (this.db.prepare('SELECT name FROM default_document_type WHERE id = 1').get() as { name: string }).name;
  }

  documentTypes(): string[] {
    const custom = this.db.prepare('SELECT name FROM document_types ORDER BY rowid').all() as { name: string }[];
    return [this.defaultDocumentType(), ...custom.map(({ name }) => name)];
  }

  addDocumentType(name: string): boolean {
    if (this.documentTypes().includes(name)) return false;
    this.db.prepare('INSERT INTO document_types (name) VALUES (?)').run(name);
    return true;
  }

  renameDocumentType(from: string, name: string): 'missing' | 'duplicate' | 'saved' {
    const types = this.documentTypes();
    if (!types.includes(from)) return 'missing';
    if (from === name) return 'saved';
    if (types.includes(name)) return 'duplicate';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (from === this.defaultDocumentType()) {
        this.db.prepare('UPDATE default_document_type SET name = ? WHERE id = 1').run(name);
      } else {
        this.db.prepare('INSERT INTO document_types (name) VALUES (?)').run(name);
        this.db.prepare('DELETE FROM document_types WHERE name = ?').run(from);
      }
      this.db.prepare('UPDATE resumes SET document_type = ? WHERE document_type = ?').run(name, from);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return 'saved';
  }

  static open(dataDir: string): Store {
    return new Store(join(dataDir, 'deungyongmun.db'));
  }

  close(): void {
    this.db.close();
  }

  seedIfEmpty(): void {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM resumes').get() as { n: number };
    if (row.n === 0) this.createResume('예시 이력서 (가상 인물)', sampleResume);
  }

  listResumes(): Omit<ResumeRecord, 'data'>[] {
    const rows = this.db.prepare('SELECT id, title, updated_at, document_type FROM resumes ORDER BY updated_at DESC').all() as unknown as ResumeRow[];
    return rows.map((r) => ({ id: r.id, title: r.title, documentType: r.document_type, updatedAt: r.updated_at }));
  }

  getResume(id: string): ResumeRecord | null {
    const row = this.db.prepare('SELECT * FROM resumes WHERE id = ?').get(id) as ResumeRow | undefined;
    return row ? toRecord(row) : null;
  }

  createResume(title: string, data: Resume, documentType: string = this.defaultDocumentType()): ResumeRecord {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO resumes (id, title, data, updated_at, document_type) VALUES (?, ?, ?, ?, ?)')
      .run(id, title, JSON.stringify(data), now, documentType);
    return { id, title, data, documentType, updatedAt: now };
  }

  updateResume(id: string, title: string, data: Resume, documentType?: string): ResumeRecord | null {
    const now = new Date().toISOString();
    const row = this.db
      .prepare('UPDATE resumes SET title = ?, data = ?, updated_at = ?, document_type = COALESCE(?, document_type) WHERE id = ? RETURNING *')
      .get(title, JSON.stringify(data), now, documentType ?? null, id) as ResumeRow | undefined;
    return row ? toRecord(row) : null;
  }

  hasSubmissionPdf(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM submission_pdfs WHERE resume_id = ?').get(id);
  }

  getSubmissionPdf(id: string): { filename: string; content: Uint8Array<ArrayBuffer> } | undefined {
    return this.db.prepare('SELECT filename, content FROM submission_pdfs WHERE resume_id = ?').get(id) as
      | { filename: string; content: Uint8Array<ArrayBuffer> }
      | undefined;
  }

  saveSubmissionPdf(id: string, filename: string, content: Uint8Array): boolean {
    return (
      this.db
        .prepare(`
        INSERT INTO submission_pdfs (resume_id, filename, content)
        SELECT id, ?, ? FROM resumes WHERE id = ?
        ON CONFLICT(resume_id) DO UPDATE SET filename = excluded.filename, content = excluded.content
      `)
        .run(filename, content, id).changes > 0
    );
  }

  deleteSubmissionPdf(id: string): boolean {
    return this.db.prepare('DELETE FROM submission_pdfs WHERE resume_id = ?').run(id).changes > 0;
  }

  listAnnotations(resumeId: string): Annotation[] {
    const rows = this.db.prepare('SELECT * FROM annotations WHERE resume_id = ? ORDER BY created_at').all(resumeId) as unknown as AnnotationRow[];
    return rows.map(toAnnotation);
  }

  /** 같은 문장에 다시 체크하면 메모만 바꾼다. */
  upsertAnnotation(resumeId: string, itemId: string, comment: string): Annotation {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO annotations (id, resume_id, item_id, comment, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (resume_id, item_id) DO UPDATE SET comment = excluded.comment`,
      )
      .run(randomUUID(), resumeId, itemId, comment, now);
    const row = this.db.prepare('SELECT * FROM annotations WHERE resume_id = ? AND item_id = ?').get(resumeId, itemId) as unknown as AnnotationRow;
    return toAnnotation(row);
  }

  deleteAnnotation(resumeId: string, itemId: string): boolean {
    return this.db.prepare('DELETE FROM annotations WHERE resume_id = ? AND item_id = ?').run(resumeId, itemId).changes > 0;
  }
}
