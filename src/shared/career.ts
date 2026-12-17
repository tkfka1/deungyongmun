export const CAREER_KINDS = {
  experience: '경력',
  projects: '프로젝트',
  skills: '기술',
  education: '학력',
  certifications: '자격증',
  custom: '성과·기타',
} as const;

export type CareerKind = keyof typeof CAREER_KINDS;
export interface CareerItem {
  kind: CareerKind;
  name: string;
  detail: string;
}
export interface CareerLink {
  from: number;
  to: number;
  label: string;
}
export interface CareerDraft {
  items: Array<Omit<CareerItem, 'kind'> & { kind: string }>;
  links: CareerLink[];
}
export interface CareerGraph {
  items: SavedCareerItem[];
  categories: CareerCategory[];
  links: Array<{ from: string; to: string; label: string }>;
}

export interface CareerRecommendation extends CareerItem {
  id: string;
  categoryName: string;
  keywords: string[];
  related: { name: string; label: string } | null;
}

export interface CareerCategory {
  id: string;
  name: string;
  kind: CareerKind;
}

export const DEFAULT_CAREER_CATEGORIES: CareerCategory[] = (Object.keys(CAREER_KINDS) as CareerKind[]).map((kind) => ({
  id: kind,
  name: CAREER_KINDS[kind],
  kind,
}));

export interface CareerPeriod {
  /** 알고 있는 자리까지만 입력한다. 예: 2024, 2024-03, 2024-03-15. 모르는 날짜는 빈 문자열이다. */
  start: string;
  end: string;
  ongoing: boolean;
}

export interface CareerItemPayload {
  categoryId: string;
  name: string;
  comment: string;
  detail?: string | null;
  period?: CareerPeriod | null;
  links?: Array<{ to: string; label: string }>;
}

export interface SavedCareerItem extends CareerItem {
  id: string;
  categoryId: string;
  categoryName: string;
  comment: string;
  period?: CareerPeriod;
  /** 세부 내용을 수정한 경우에만 메모에서 모은 원문을 함께 돌려준다. */
  originalDetail?: string;
}

export interface CareerResumeSelection {
  id: string;
  detail: string;
}
