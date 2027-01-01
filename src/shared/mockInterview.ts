export const interviewKinds = ['직무', '기술', '경험', '인성', '종합'] as const;
export const interviewCriteria = [
  { key: 'relevance', label: '질문 이해', guide: '묻는 내용에 직접 답하고 직무와 연결했는지' },
  { key: 'evidence', label: '구체성', guide: '본인이 한 일과 결과를 실제 사례로 설명했는지' },
  { key: 'reasoning', label: '판단 근거', guide: '선택한 이유와 대안, 한계를 설명했는지' },
  { key: 'clarity', label: '전달력', guide: '핵심부터 말하고 듣는 사람이 이해하기 쉽게 풀어냈는지' },
] as const;
export type InterviewScores = Record<(typeof interviewCriteria)[number]['key'], number>;
export interface NewMockInterview {
  jobId?: string;
  applicationId?: string;
  kind: (typeof interviewKinds)[number];
  questionCount: number;
  focus: string;
}
export interface MockAnswer {
  question: string;
  answer: string;
  feedback: string;
  suggestion: string;
  scores: InterviewScores;
}
export interface MockInterviewSummary extends NewMockInterview {
  id: string;
  company: string;
  title: string;
  status: 'pending' | 'completed';
  createdAt: string;
  completedAt: string | null;
  score: number | null;
}
export interface MockInterview extends MockInterviewSummary {
  summary: string;
  strengths: string[];
  improvements: string[];
  answers: MockAnswer[];
}
export function answerScore(scores: InterviewScores) {
  return interviewCriteria.reduce((sum, { key }) => sum + scores[key], 0);
}
export function interviewScore(answers: MockAnswer[]) {
  if (!answers.length) return null;
  return Math.round(answers.reduce((sum, answer) => sum + answerScore(answer.scores), 0) / answers.length);
}
