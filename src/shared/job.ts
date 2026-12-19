// 채용공고 데이터 모델. 공고 대시보드(jobs)가 채우고, AI 맞춤 작성이 읽는다.

export const APPLICATION_STATUSES = ['지원 예정', '서류 제출', '과제', '1차 면접', '2차 면접', '최종 합격', '불합격', '보류', '보관'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export interface JobPosting {
  id: string;
  /** 'wanted' | 'manual' 등 수집처 */
  source: string;
  /** 수집처 안에서의 공고 id (중복 제거용). 직접 입력한 공고는 null */
  sourceId: string | null;
  url: string | null;
  company: string;
  title: string;
  location: string | null;
  /** 경력 요건 원문 (예: "경력 3~7년") */
  experience: string | null;
  /** 공고 본문 (주요 업무, 자격 요건, 우대 사항 등). 마크다운 또는 일반 텍스트 */
  description: string;
  /** 0~100. 내 이력서와 맞는 정도 (코드 계산). 계산 전이면 null */
  fitScore: number | null;
  status: 'new' | 'saved' | 'hidden';
  createdAt: string;
  updatedAt: string;
}

export type RequirementKind = 'required' | 'preferred' | 'responsibility' | 'other';
export type RequirementStatus = 'resume' | 'career' | 'review';

export interface JobRequirement {
  kind: RequirementKind;
  text: string;
  status: RequirementStatus;
  evidence: { source: 'resume' | 'career'; title: string; excerpt: string }[];
  missing: string[];
}

export interface RequirementReview {
  source: 'local' | 'ai' | 'fallback';
  resumeTitle: string | null;
  requirements: JobRequirement[];
  truncated: boolean;
}
