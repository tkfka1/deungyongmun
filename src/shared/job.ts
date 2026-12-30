// 채용공고 데이터 모델. 공고 대시보드(jobs)가 채우고, AI 맞춤 작성이 읽는다.

export const APPLICATION_STATUSES = ['지원 예정', '서류 제출', '과제', '1차 면접', '2차 면접', '최종 합격', '불합격', '보류', '보관'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export interface JobCover {
  revision: string;
  kind: 'posting' | 'company';
  sourceUrl?: string;
}

export interface JobPosting {
  /** 이미지 본문은 프로필별 공고 이미지 API에서만 불러온다. */
  cover?: JobCover;
  /** 이 공고에 직접 올린 이미지가 없을 때만 다른 공고의 회사 사진을 참조한다. */
  companyCover?: JobCover & { jobId: string };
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
  source: 'local' | 'agent' | 'ai' | 'fallback';
  resumeTitle: string | null;
  requirements: JobRequirement[];
  truncated: boolean;
}

/** 공고별 포트폴리오 일치도. 점수는 확인한 요건과의 일치 정도이며 합격 확률을 뜻하지 않는다. */
export interface JobInsight {
  basis: 'portfolio' | 'resume';
  deadline: string | null;
  jobId: string;
  resumeId: string | null;
  resumeTitle: string | null;
  documentCount: number;
  hasSubmissionPdf: boolean;
  score: number | null;
  level: 'strong' | 'possible' | 'check' | 'unknown';
  matched: string[];
  missing: string[];
  source: 'local' | 'agent' | 'ai';
  summary: string;
  providerId?: string;
  model?: string | null;
  reportedModel?: string;
  analyzedAt?: string;
}

/** 사용자가 지정한 대표 문서를 우선한다. 나머지 문서 중에는 이력서 탭의 최신 문서만 선택한다. */
export function jobResume<T extends { id: string; documentType: string }>(documents: T[], primary: string | null, defaultType = '이력서'): T | undefined {
  return (
    documents.find((doc) => doc.id === primary) ??
    documents.find(({ documentType }) => documentType === defaultType || /(?:이력서|\br[eé]sum[eé]|\bCV)$/iu.test(documentType.trim()))
  );
}

/** 공고 검토는 일치율 계산과 분리한다. 새 질문을 취소해도 이전 답변은 남는다. */
export interface JobReview {
  revision: string | null;
  pending: { question: string; requestedAt: string } | null;
  answer: {
    decision: 'recommend' | 'check' | 'pass';
    reason: string;
    concern: string;
    nextStep: string;
    reviewedAt: string;
    outdated: boolean;
  } | null;
}
