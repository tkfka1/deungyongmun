// 저장소: Node 내장 SQLite. 네이티브 모듈 빌드가 필요 없다.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DOCUMENT_TYPES, RESUME_TYPE, type Annotation, type Resume, type ResumeRecord } from '../shared/resume.js';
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
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('resumes') WHERE name = 'document_type'").get()) {
      this.db.exec("ALTER TABLE resumes ADD COLUMN document_type TEXT NOT NULL DEFAULT '이력서'");
    }
  }

  documentTypes(): string[] {
    const custom = this.db.prepare('SELECT name FROM document_types ORDER BY rowid').all() as { name: string }[];
    return [...DOCUMENT_TYPES, ...custom.map(({ name }) => name)];
  }

  addDocumentType(name: string): boolean {
    if (this.documentTypes().includes(name)) return false;
    this.db.prepare('INSERT INTO document_types (name) VALUES (?)').run(name);
    return true;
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

  createResume(title: string, data: Resume, documentType: string = RESUME_TYPE): ResumeRecord {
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
