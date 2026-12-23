import { collectItems, type Bullet, type Entry, type Resume, type Section } from './resume.js';

/** 제목은 문단 ID와 별도로 취급해 저장 형식, 체크 및 PDF 편집 API를 그대로 유지한다. */
export interface ChatTarget extends Bullet {
  section: Section;
  owner: Entry;
  heading: boolean;
}

export function headingId(sectionId: string, entryId: string): string {
  return `heading:${sectionId.length}:${sectionId}:${entryId}`;
}

function editableHeading(section: Section, entry: Entry) {
  if (!['projects', 'summary', 'custom'].includes(section.kind)) return false;
  if (!entry.title.trim() || /주식회사|유한회사|㈜|\(주\)|대학교|고등학교|재직\s*중|취득일|(?:19|20)\d{2}(?!\d)|\?\s*$/u.test(entry.title)) return false;
  // 지원서에 고정된 질문, 회사·학력·자격을 사용자 섹션으로 가져온 경우에도 그대로 둔다.
  return !/^(?:경력|재직|근무|학력|교육|자격|면허)(?:\s*사항|\s*이력|증)?$/.test(section.title.trim()) && !/주십시오|주세요|하시오|바랍니다/u.test(entry.title);
}

export function chatTargets(resume: Resume, headings: boolean): Map<string, ChatTarget> {
  const result = new Map<string, ChatTarget>();
  const reserved = headings ? collectItems(resume) : null;
  const seen = new Set<string>();
  for (const section of resume.sections) {
    for (const owner of section.entries) {
      if (reserved) {
        const id = headingId(section.id, owner.id);
        if (!reserved.has(id)) {
          if (seen.has(id)) result.delete(id);
          else if (id.length <= 200 && !/[\r\n[\]<>]/.test(id) && editableHeading(section, owner)) {
            result.set(id, { id, text: owner.title, section, owner, heading: true });
          }
          seen.add(id);
        }
      }
      if (owner.text) result.set(owner.text.id, { ...owner.text, section, owner, heading: false });
      for (const bullet of owner.bullets) result.set(bullet.id, { ...bullet, section, owner, heading: false });
    }
  }
  return result;
}
