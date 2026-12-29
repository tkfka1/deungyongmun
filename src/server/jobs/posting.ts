import type { RequirementKind } from '../../shared/job.js';

export interface PostingLine {
  kind: RequirementKind;
  text: string;
}

type Section = RequirementKind | 'skip';

const headings: [Section, RegExp][] = [
  [
    'required',
    /^(?:필수(?:조건|요건|사항|역량|자격)?|자격(?:요건|사항|조건)|지원(?:자격|요건|경험)|이런분(?:을(?:찾아요|찾습니다|원해요|기다려요|모셔요)|과함께하고싶어요|이필요해요)|필수자격요건|(?:minimum|basic|required)?qualifications|requirements|musthaves?)$/i,
  ],
  [
    'preferred',
    /^(?:우대(?:사항|조건|요건|역량)?|이런(?:분이면|분이라면|경험이있으면|경험이있다면|경험을가진분이면)(?:더)?좋아요|preferred(?:qualifications|skills)?|nicetohaves?|preferredrequirements)$/i,
  ],
  [
    'responsibility',
    /^(?:(?:담당|주요|수행)?업무|주요역할|하는일|함께할일|합류하면함께할업무(?:예요|에요)|이런일을(?:해요|합니다|함께해요)|주요담당업무|(?:key)?responsibilities|whatyou['’]lldo)$/i,
  ],
  ['other', /^(?:(?:사용|주요)?기술(?:스택|환경)|techstack)$/i],
  [
    'skip',
    /^(?:(?:회사|팀|조직|포지션)소개|합류하게될팀에대해알려드려요|(?:채용|지원|합류|전형|면접)(?:방법|절차|과정|안내|일정|프로세스|단계|전형)|제출서류|접수기간(?:및방법)?|(?:.+로의)?합류여정|함께할동료를위한한마디|지원시유의사항|기타안내|복지(?:및혜택|제도)?|복리후생|혜택및복지|근무(?:지|조건|환경)|유의사항|이력서(?:는이렇게작성하시는걸추천해요|작성팁)|benefits|aboutus|howtoapply|hiringprocess)$/i,
  ],
];

function heading(text: string): Section | undefined {
  const label = text.replace(/[\s*#_[\]【】.?!\p{Extended_Pictographic}]+|\uFE0F/gu, '');
  return headings.find(([, pattern]) => pattern.test(label))?.[0];
}

// 공고의 실제 문장은 유지하고 채용 안내와 제출 지시만 비교 대상에서 제외한다.
function instruction(text: string): boolean {
  if (/채용(?:입니다|이에요|예요|이다)[.。]?$/u.test(text) && !/경험|필수|우대|자격|담당/u.test(text)) return true;
  if (/^(?:채용\s*)?(?:문의(?:처)?|연락처|담당자|리크루터|담당\s*리크루터|지원\s*문의)(?:[:：\s]|$)/u.test(text)) return true;
  if (/(?:정규직|계약직|인턴)\s*채용(?:입니다|이다|합니다|한다)?[.。]?$/u.test(text) && !/경험|경력|역량|필수|우대|자격|담당/u.test(text)) return true;
  if (/^지원\s*시\s/u.test(text) && /(?:포트폴리오|이력서|지원서|링크).*(?:필요|필수)/u.test(text) && !/경험|역량/u.test(text)) return true;
  if (/(?:이력서|포트폴리오|지원서|자기소개서).*(?:작성|제출|첨부|적어|보여|담아|포함|기재|알려)/.test(text)) return true;
  return (
    /^(?:(?:공식\s*)?채용\s*(?:안내|페이지|공고|문의|일정|사이트|절차|전형|링크)|서류\s*(?:전형|접수)|지원\s*(?:방법|하기|마감|기간)|https?:\/\/|.*(?:기재|제출|첨부)해\s*주세요)/i.test(
      text,
    ) && !/(?:운영|개발|기획|담당|구축|설계|관리|개선)\s*(?:경험|역량|능력|업무|담당|및|하|$)/.test(text)
  );
}

// 공고 아래에 따로 붙인 개인 검토 기록은 채용 요건과 AI 입력에서 제외한다.
export function postingBody(description: string) {
  const marker = /^[\t #>*•[【_-]*(?:(?:지원|공고)[\t ]*(?:검토[\t ]*)?|(?:개인|비공개|내부|검토)[\t ]*)(?:메모|노트)(?=[\t :：\]】(（*]|$)/mu;
  const start = description.search(marker);
  return start < 0 ? description : description.slice(0, start).trimEnd();
}

export function postingLines(description: string, prepare?: (text: string) => string): PostingLine[] {
  const body = postingBody(description);
  let section: Section = 'other';
  const result: PostingLine[] = [];
  for (const raw of (prepare ? prepare(body) : body).split(/\r?\n|[•▪●]|(?<=[.!?])\s+/u)) {
    let text = raw.replace(/^(?:[\s#>*·-]|\d+[.)]\s)+/u, '').trim();
    if (!text || /^\d+[.)]$/.test(text)) continue;
    const parts = text.match(/^([^:：\]】]{1,60})[:：\]】]\s*(.*)$/u);
    const found = heading(parts?.[1] ?? text);
    if (found) {
      section = found;
      text = parts?.[2]?.replace(/^\*+\s*/, '') ?? '';
    }
    if (section === 'skip' || !text || instruction(text) || /^(?:회사명|공고명|포지션|모집부문|근무지|근무형태|고용형태|마감일|연락처|문의)\s*[:：]/.test(text))
      continue;
    const kind = /우대|있으면\s*좋/.test(text) ? 'preferred' : /필수/.test(text) ? 'required' : section;
    result.push({ kind, text });
  }
  return result;
}

// 본문에 연월일과 마감 표현이 명시된 경우만 표시한다. 접수 시작일이나 개인 메모의 날짜는 쓰지 않는다.
export function postingDeadline(description: string): string | null {
  const body = postingBody(description);
  const dates = new Set<string>();
  const pattern =
    /(?<label>(?:접수|지원)\s*(?:기한|기간)|(?:(?:접수|지원)\s*)?마감(?:일시|일)?)\s*(?:은|는|[:：])?\s*(20\d\d)\s*[.년/-]\s*(\d{1,2})\s*[.월/-]\s*(\d{1,2})(?!\d)\s*일?/gu;
  for (const match of body.matchAll(pattern)) {
    const after = body.slice(match.index + match[0].length, match.index + match[0].length + 40);
    if (/^[^\n]{0,15}(?:부터|[~∼–—]|-\s*\d)/u.test(after)) continue;
    if (match[1].endsWith('기간') && !/^[^\n]{0,30}까지/u.test(after)) continue;
    const date = [match[2], match[3].padStart(2, '0'), match[4].padStart(2, '0')].join('-');
    const time = Date.parse(date);
    if (Number.isFinite(time) && new Date(time).toISOString().startsWith(date)) dates.add(date);
  }
  return dates.size === 1 ? [...dates][0] : null;
}
