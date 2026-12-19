const questions = {
  results: '성과를 어떤 지표로 확인했나요? 비교한 기간과 측정 방법을 설명해 주세요.',
  recovery: '처음 발견한 징후는 무엇이었나요? 원인을 좁힌 순서와 재발을 막기 위한 조치를 설명해 주세요.',
  teamwork: '팀원과 역할을 어떻게 나눴나요? 본인이 직접 조율한 결정 한 가지를 설명해 주세요.',
  choice: '어떤 대안을 검토했나요? 선택한 방법의 장점과 감수한 제약을 설명해 주세요.',
  ownership: '이 경험에서 직접 책임진 일은 무엇이었나요? 문제를 해결한 과정을 순서대로 설명해 주세요.',
  transfer: '이 경험을 지원 직무에 적용한다면 어떤 점을 그대로 쓰고 무엇을 바꾸겠어요?',
};

type Angle = keyof typeof questions;
interface Excerpt {
  text: string;
  page: number;
  angle: Angle;
}
const sensitive =
  /@|https?:|www\.|github\.|linkedin\.|\d{6}|(?:\+82|0\d{1,2})[\s.-]?\d{3,4}[\s.-]?\d{4}|(?:도로|[가-힣]{2,}[로길])\s*\d+|성명|이름|생년|출생|주소|거주지|연락|전화|휴대폰|이메일|주민|가족|지원자|등록번호|인적사항|\b(?:e-?mail|phone|address|contact|name|tel)\b/i;
const metric = /\d[\d,.]*\s*(?:%|배|건|명|분|시간|초|회|원|개|일|ms\b|[kmgt]b\b|tps\b)/i;
const action =
  /기획|운영|설계|제작|개발|담당|구축|전환|도입|적용|실행|자동화|배포|분석|개선|검증|구현|최적화|관리|진행|프로젝트|설득|고객|매출|기여|리드|주도|구성|수행|\b(?:built|led|designed|developed|implemented|managed|migrated|delivered)\b/i;
const result = /절감|단축|향상|감소|증가|달성|해소|낮췄|줄였|높였|개선|해결|효과|결과|\b(?:reduced|improved|increased|achieved)\b/i;

function focus(text: string): Angle {
  if (/장애|복구|오류|실패|재발|원인|사고|incident|outage/i.test(text)) return 'recovery';
  if (metric.test(text) || result.test(text)) return 'results';
  if (/협업|합의|조율|설득|협의|공동|협력|소통|갈등|리드|팀원/.test(text)) return 'teamwork';
  if (/설계|도입|전환|선택|비교|이관|구성|검토|대안/.test(text)) return 'choice';
  return 'ownership';
}

/** PDF 문장을 그대로 발췌한다. 연락처나 인적 사항이 섞인 문장은 통째로 건너뛴다. */
export function practiceQuestions(pages: string[], position: string) {
  const keywords = new Set(position.toLowerCase().match(/[\p{L}\p{N}+#]{2,}/gu));
  const seen = new Set<string>();
  const candidates: (Excerpt & { score: number })[] = [];
  pages.forEach((page, index) => {
    for (const line of page.split(/[\r\n•\u25aa●]+|(?<=[.!?。])\s+|\s+[–—-]\s+/)) {
      const text = line.trim().replace(/\s+/g, ' ');
      if (text.length < 10 || text.length > 360 || sensitive.test(text)) continue;
      if (!action.test(text) && !result.test(text) && !/장애|협업|복구/.test(text)) continue;
      const key = text.toLowerCase().replace(/[\s\p{P}]/gu, '');
      if (seen.has(key)) continue;
      seen.add(key);
      const relevant = [...keywords].some((word) => text.toLowerCase().includes(word));
      const score = Number(relevant) * 4 + Number(metric.test(text)) * 2 + Number(action.test(text)) + Number(result.test(text));
      candidates.push({ text, page: index + 1, angle: focus(text), score });
    }
  });

  candidates.sort((a, b) => b.score - a.score);
  const chosen: Excerpt[] = [];
  for (const item of candidates) {
    if (chosen.length === 5) break;
    if (!chosen.some((q) => q.angle === item.angle)) chosen.push(item);
  }
  if (chosen.length) {
    for (const angle of ['ownership', 'choice', 'transfer'] as const) {
      if (chosen.length >= 3) break;
      if (chosen.some((q) => q.angle === angle)) continue;
      const excerpt = candidates.find((item) => !chosen.some((q) => q.text === item.text)) ?? chosen[0];
      chosen.push({ ...excerpt, angle });
    }
  }
  return chosen.map(({ page, text, angle }) => ({ page, text, question: questions[angle], angle }));
}

export function coaching(answer: string, angle: Angle) {
  const tips: string[] = [];
  if (!/당시|문제|상황|목표|제약|기존|때문|필요|원인|과제|위해/.test(answer)) tips.push('당시의 문제나 목표를 첫 문장에 담아 보세요.');
  if (!/제가|저는|직접|주도|담당|제안|책임|결정/.test(answer) || !action.test(answer))
    tips.push('팀 전체의 일과 구분해 본인이 직접 한 행동을 한 가지 짚어 보세요.');
  if (angle === 'choice' && !/대안|대신|비교|고려|제약|단점|감수/.test(answer)) tips.push('다른 방법을 선택하지 않은 이유와 감수한 단점을 덧붙여 보세요.');
  if (angle === 'recovery' && !/재발|예방|검증|경보|테스트|모니터링/.test(answer)) tips.push('같은 문제가 다시 생기지 않도록 바꾼 점을 덧붙여 보세요.');
  if (angle === 'teamwork' && !/합의|설득|조율|공유|협의|소통/.test(answer)) tips.push('의견이 달랐을 때 어떤 근거로 합의했는지 떠올려 보세요.');
  if (angle === 'transfer' && !/직무|지원|앞으로|적용|활용/.test(answer)) tips.push('지원한 직무에서 이 경험을 활용할 상황을 예로 들어 보세요.');
  if (metric.test(answer) && !/대비|기준|전후|비교|측정|에서\s*\d|→/.test(answer)) tips.push('숫자를 확인한 자료와 비교 기간을 함께 밝혀 보세요.');
  else if (!result.test(answer) && !metric.test(answer)) tips.push('일을 마친 뒤 확인한 변화를 설명해 보세요. 수치가 없어도 됩니다.');
  return tips.length ? tips : ['이번에는 핵심 결론부터 말하고 실제 사례를 이어서 1분 안에 다시 답해 보세요.'];
}
