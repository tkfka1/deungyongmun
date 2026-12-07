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
  items: CareerItem[];
  links: CareerLink[];
}
export interface CareerGraph {
  items: Array<CareerItem & { id: string }>;
  links: Array<{ from: string; to: string; label: string }>;
}

export interface CareerRecommendation extends CareerItem {
  id: string;
  keywords: string[];
  related: { name: string; label: string } | null;
}
