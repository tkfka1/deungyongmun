import type { CareerItem, CareerKind } from './career.js';

export const interviewLabels = {
  role: '담당 역할',
  action: '수행 내용',
  result: '성과',
  basis: '비교 기준',
  reflection: '배운 점',
  study: '전공·과정',
  issuer: '발급 기관',
  source: '근거 자료',
} as const;

export type InterviewField = keyof typeof interviewLabels;
export type InterviewAnswers = Partial<Record<InterviewField, string>>;
export type InterviewPrompts = Partial<Record<Exclude<InterviewField, 'source'>, string>>;
export const interviewTopics = ['장애 대응', '배포', '자동화', '비용', '성능', '운영', '일반'] as const;

const fields: Record<CareerKind, InterviewField[]> = {
  experience: ['role', 'action', 'result', 'basis', 'reflection', 'source'],
  projects: ['role', 'action', 'result', 'basis', 'reflection', 'source'],
  skills: ['action', 'result', 'basis', 'source'],
  education: ['study', 'reflection', 'source'],
  certifications: ['issuer', 'action', 'source'],
  custom: ['role', 'action', 'result', 'basis', 'reflection', 'source'],
};

const cues: Record<InterviewField, RegExp> = {
  role: /담당|역할|책임자|팀장|리드|엔지니어|개발자|설계자|직무|직책/,
  action: /구축|개발(?!자)|구현|설계(?!자)|도입|적용|작성|이관|분석|구성|전환|수행|운영했|자동화했/,
  result: /절감|단축|감소|증가|향상|해소|개선했|달성|낮췄|줄였|높였/,
  basis: /(?:이전|전월|기존|전년|직전|도입 전|변경 전).{0,20}(?:대비|비교|보다)|\d[^\n]{0,15}(?:→|에서|->)\s*\d/,
  reflection: /배웠|깨달|교훈|배운 점|회고|다음에는/,
  study: /전공|학과|학사|석사|박사|과정/,
  issuer: /발급처|발급 기관|발급기관|시행 기관|주관 기관/,
  source: /(?:근거|출처|증빙)(?: 자료)?\s*[·:：]\s*\S/,
};

export function careerInterview({ kind, name, detail, comment }: CareerItem & { comment: string }, answers: InterviewAnswers = {}) {
  const text = `${name}\n${detail}`;
  const topic = interviewTopics.find((word) => text.includes(word)) ?? '일반';
  const known = (key: InterviewField) => {
    const body = key === 'source' ? comment : detail;
    return body.includes(`${interviewLabels[key]} · `) || cues[key].test(body);
  };
  const missing = fields[kind].filter((field) => {
    // 수치만 적은 답변은 비교 기준을 추가로 묻고, 이전에 적은 답변은 검토 화면에서 유지합니다.
    if (field === 'basis') {
      if (answers.basis?.trim()) return true;
      const result = answers.result ?? '';
      if (!known('result') && (!/\d/.test(result) || cues.basis.test(result))) return false;
    }
    return !known(field);
  });
  const subject = topic === '일반' ? '이 경험' : `${topic} 관련 업무`;
  const questions: Record<InterviewField, string> = {
    role: `${subject}에서 본인이 책임진 범위는 어디까지였나요?`,
    action: kind === 'certifications' ? '자격을 취득한 뒤 어떤 업무에 활용했나요?' : '문제를 해결하기 위해 직접 무엇을 어떻게 했나요?',
    result: '그 결과 어떤 변화가 있었나요?',
    basis: '변화의 크기를 어떤 기준으로 비교했나요?',
    reflection: kind === 'education' ? '배운 내용을 어디에 적용했나요?' : '다음에 비슷한 일을 한다면 무엇을 다르게 하겠어요?',
    study: '어떤 전공이나 교육 과정을 이수했나요?',
    issuer: '어느 기관에서 발급했나요?',
    source: '나중에 이 내용을 확인할 수 있는 자료는 무엇인가요?',
  };
  const request = { kind, topic, fields: missing.filter((field) => field !== 'source').filter((field) => field !== 'basis' || known('result')) };
  return { missing, questions, request };
}

export function appendInterview(detail: string, comment: string, answers: InterviewAnswers) {
  const lines = { detail, comment };
  for (const field of Object.keys(interviewLabels) as InterviewField[]) {
    const value = answers[field]?.trim();
    if (!value) continue;
    const target = field === 'source' ? 'comment' : 'detail';
    lines[target] += `${lines[target] ? '\n' : ''}${interviewLabels[field]} · ${value}`;
  }
  return lines;
}
