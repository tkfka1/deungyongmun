import type { DocumentDraft } from './preparation.js';
import { collectItems } from './resume.js';

// 프로젝트 제목은 항목 ID로 식별한다. 자기소개서 문항, 재직 회사와 기간은 초안에서 바꿀 수 없다.
export function draftFields(doc: DocumentDraft) {
  const fields = collectItems(doc.data);
  if (doc.kind !== 'essay') {
    for (const section of doc.data.sections) {
      if (section.kind !== 'projects') continue;
      for (const entry of section.entries) {
        fields.set(entry.id, {
          id: entry.id,
          get text() {
            return entry.title;
          },
          set text(value) {
            entry.title = value;
          },
        });
      }
    }
  }
  return fields;
}

export function draftWithEdits(doc: DocumentDraft, edits: Record<string, string>) {
  const copy = { ...doc, data: structuredClone(doc.data) };
  for (const [id, field] of draftFields(copy)) if (Object.hasOwn(edits, id)) field.text = edits[id]!;
  return copy;
}

export function editProblem(docs: DocumentDraft[], edits: Record<string, string>): string | undefined {
  const unknown = new Set(Object.keys(edits));
  for (const doc of docs) {
    for (const id of draftFields(doc).keys()) {
      if (unknown.delete(id) && Object.hasOwn(doc.sources, id) && (edits[id]!.length > 200 || /[\r\n]/.test(edits[id]!)))
        return '프로젝트 제목은 한 줄로 200자까지 입력하세요.';
    }
  }
  if (unknown.size) return '초안에 없는 문장입니다.';
}
