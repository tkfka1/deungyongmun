// 이력서 데이터 모델.
// 문장(bullet)과 문단(text)마다 고유 id를 둔다. 체크, 메모, AI 수정 제안이 모두 이 id로 문장을 가리킨다.

export interface Bullet {
  id: string;
  text: string;
}

export interface Entry {
  id: string;
  /** 회사명, 프로젝트명, 학교명 등 */
  title: string;
  /** 직함, 전공 등 */
  subtitle?: string;
  /** 2022.03 – 현재 */
  period?: string;
  /** 문단 하나로 된 설명 */
  text?: Bullet;
  /** 기록에서 확인된 프로젝트 관계. 화살표 방향은 저장한 관계 그대로 유지한다. */
  connections?: { from: string; label: string; to: string }[];
  bullets: Bullet[];
}

export type SectionKind = 'summary' | 'experience' | 'projects' | 'skills' | 'education' | 'certifications' | 'custom';

export interface Section {
  id: string;
  kind: SectionKind;
  title: string;
  entries: Entry[];
}

export interface Basics {
  name: string;
  headline?: string;
  email?: string;
  phone?: string;
  links: string[];
}

/** 이력서 레이아웃. 미리보기와 PDF가 같은 레이아웃으로 그려진다. */
export const TEMPLATES = [
  { id: 'classic', name: '클래식', desc: '검은 제목 줄, 가장 무난한 형식' },
  { id: 'modern', name: '모던', desc: '주홍 강조색과 왼쪽 선' },
  { id: 'sidebar', name: '사이드바', desc: '기술·학력을 왼쪽 칸에 따로' },
  { id: 'minimal', name: '미니멀', desc: '선 없이 여백으로 나눔' },
  { id: 'report', name: '리포트', desc: '경력과 프로젝트를 구분하고 쪽 번호를 표시' },
  { id: 'compact', name: '컴팩트', desc: '작은 글씨로 한 장에 많이' },
] as const;

export type TemplateId = (typeof TEMPLATES)[number]['id'];

export const isTemplateId = (v: unknown): v is TemplateId => TEMPLATES.some((t) => t.id === v);

export interface Resume {
  version: 1;
  basics: Basics;
  sections: Section[];
  /** 레이아웃. 없으면 classic */
  template?: TemplateId;
}

export const RESUME_TYPE = '이력서';

export interface ResumeRecord {
  documentType: string;
  id: string;
  title: string;
  data: Resume;
  updatedAt: string;
}

export interface Annotation {
  id: string;
  resumeId: string;
  /** 체크한 문장 id (Bullet.id) */
  itemId: string;
  comment: string;
  createdAt: string;
}

/** 이력서 안의 모든 문장을 id → 문장으로 모은다. */
export function collectItems(resume: Resume): Map<string, Bullet> {
  const items = new Map<string, Bullet>();
  for (const section of resume.sections) {
    for (const entry of section.entries) {
      if (entry.text) items.set(entry.text.id, entry.text);
      for (const bullet of entry.bullets) items.set(bullet.id, bullet);
    }
  }
  return items;
}

/** 저장 전에 최소한의 모양을 확인한다. 잘못된 입력이면 이유를 돌려준다. */
export function validateResume(value: unknown): string | null {
  if (!value || typeof value !== 'object') return '이력서는 객체여야 합니다.';
  const r = value as Partial<Resume>;
  if (r.version !== 1) return 'version은 1이어야 합니다.';
  if (!r.basics || typeof r.basics.name !== 'string') return 'basics.name이 필요합니다.';
  if (!Array.isArray(r.basics.links)) return 'basics.links는 배열이어야 합니다.';
  if (!Array.isArray(r.sections)) return 'sections는 배열이어야 합니다.';
  if (r.template !== undefined && !isTemplateId(r.template)) return '알 수 없는 레이아웃입니다.';
  const ids = new Set<string>();
  const isBullet = (b: unknown): b is Bullet => !!b && typeof (b as Bullet).id === 'string' && typeof (b as Bullet).text === 'string';
  for (const s of r.sections) {
    if (!s || typeof s.id !== 'string' || typeof s.title !== 'string' || !Array.isArray(s.entries)) {
      return '섹션 형식이 올바르지 않습니다.';
    }
    for (const e of s.entries) {
      if (!e || typeof e.id !== 'string' || typeof e.title !== 'string' || !Array.isArray(e.bullets)) {
        return `섹션 "${s.title}"의 항목 형식이 올바르지 않습니다.`;
      }
      if (
        e.connections !== undefined &&
        (!Array.isArray(e.connections) ||
          e.connections.length > 16 ||
          e.connections.some(
            (c: unknown) =>
              !c ||
              typeof c !== 'object' ||
              !['from', 'label', 'to'].every(
                (k) =>
                  typeof (c as Record<string, unknown>)[k] === 'string' &&
                  !!(c as Record<string, string>)[k].trim() &&
                  (c as Record<string, string>)[k].length <= 300,
              ),
          ))
      ) {
        return '프로젝트 연결은 시작, 관계, 도착을 모두 입력하세요. 항목당 최대 16건입니다.';
      }
      const bullets = e.text ? [e.text, ...e.bullets] : e.bullets;
      for (const b of bullets) {
        if (!isBullet(b)) return `"${e.title}"의 문장 형식이 올바르지 않습니다.`;
        if (ids.has(b.id)) return `문장 id가 중복됩니다: ${b.id}`;
        ids.add(b.id);
      }
    }
  }
  return null;
}
