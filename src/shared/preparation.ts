import type { Resume } from './resume.js';

export const DRAFT_NAMES = { resume: '이력서', career: '경력기술서', essay: '자기소개서', portfolio: '포트폴리오' } as const;
export type DraftKind = keyof typeof DRAFT_NAMES;
export interface EssayQuestion {
  question: string;
  limit: number;
}
export interface DocumentDraft {
  kind: DraftKind;
  title: string;
  documentType: string;
  data: Resume;
  sources: Record<string, { name: string; detail: string; limit?: number; rewritten?: boolean }>;
}
export interface DraftPreview {
  token: string;
  documents: DocumentDraft[];
  warnings: string[];
}
export interface SourceChange {
  id: string;
  kind: DraftKind;
  changes: string[];
  questions: EssayQuestion[];
}
export function essayIssues(doc: DocumentDraft) {
  const issues: string[] = [];
  const used = new Map<string, number>();
  if (doc.kind === 'essay')
    doc.data.sections
      .flatMap((s) => s.entries)
      .forEach((entry, index) => {
        const text = entry.text?.text.trim() || '';
        const limit = doc.sources[entry.id]?.limit;
        const n = index + 1;
        if (!text) issues.push(`${n}번 답변을 작성해 주세요.`);
        if (limit && Array.from(text).length > limit) issues.push(`${n}번 답변이 ${limit}자를 넘습니다.`);
        for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
          const key = sentence
            .normalize('NFKC')
            .replace(/[\s\p{P}]/gu, '')
            .toLowerCase();
          if (!key || (key.length < 12 && sentence !== text)) continue;
          if (used.has(key) && used.get(key) !== n) {
            issues.push(`${used.get(key)}번과 ${n}번에 같은 문장이 있습니다.`);
            break;
          }
          used.set(key, n);
        }
      });
  return issues;
}

export interface ReviewFinding {
  perspective: 'recruiter' | 'practitioner' | 'language';
  code: string;
  location: string;
  reason: string;
  suggestion: string;
  itemId?: string;
  entryId?: string;
  excerpt?: string;
  page?: number;
}

export interface ContentReview {
  findings: ReviewFinding[];
  source: 'draft' | 'editor' | 'submission';
  requiredCount: number;
  truncated?: boolean;
}

export interface SubmissionReview {
  contentReview?: ContentReview;
  origin: 'submission' | 'editor';
  pages: number;
  text: string[];
  warnings: string[];
  compactPages: number | null;
  fingerprint: string;
}
export interface ArchiveSummary {
  id: string;
  resumeId: string;
  title: string;
  createdAt: string;
  origin: SubmissionReview['origin'];
  pages: number;
}

/** 같은 문장이 반복되면 한 번에 한 건씩 대조한다. PDF의 줄바꿈은 무시한다. */
export function changedText(before: string[], after: string[]) {
  const sentences = (pages: string[]) =>
    pages
      .join(' ')
      .replace(/\s+/gu, ' ')
      .split(/(?<=[.?!。])\s+|[•●▪]/gu)
      .map((s) => s.trim())
      .filter(Boolean);
  function subtract(list: string[], other: string[]) {
    const counts = new Map<string, number>();
    for (const value of other) counts.set(value, (counts.get(value) ?? 0) + 1);
    return list.filter((value) => {
      const count = counts.get(value);
      if (!count) return true;
      counts.set(value, count - 1);
      return false;
    });
  }
  const a = sentences(before),
    b = sentences(after);
  return { removed: subtract(a, b), added: subtract(b, a) };
}

export interface DraftCheckpoint {
  revision: string;
  savedAt: string;
  stale: boolean;
  kinds: DraftKind[];
}
export interface RestoredDraft {
  preview: DraftPreview;
  edits: Record<string, string>;
  revision: string;
  stale: boolean;
}
