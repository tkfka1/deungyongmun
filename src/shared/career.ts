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

export interface SavedCareerItem extends CareerItem {
  id: string;
  categoryId: string;
  categoryName: string;
  comment: string;
}

export interface CareerResumeSelection {
  id: string;
  detail: string;
}
