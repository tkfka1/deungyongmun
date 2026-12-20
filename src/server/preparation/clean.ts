import type { CareerGraph, SavedCareerItem } from '../../shared/career.js';

// 메모의 관리 정보와 개인 연락처는 초안·AI 입력에서 모두 제외한다.
// '메모리'나 '출처를 검증' 같은 업무 설명은 유지하고 독립된 표기만 찾는다.
const privateLabel =
  /(?:^|[\s|·,;:()[\]{}【】•※*#>—–-])(?:(?:(?:내부|사내|개인|비공개|검토|관리|보관|참고|면접|(?:지원서\s*)?작성)(?:용)?\s*)?(?:메모|코멘트|노트|참고\s*사항)|(?:자료\s*)?출처|원문\s*(?:위치|파일|경로|링크)|확인\s*상태|증빙\s*(?:자료|위치|링크)|비공개|외부\s*공유\s*금지|제출\s*(?:금지|제외)|private(?=\s*[:\]])|todo|fixme)(?=$|[\s:：()[\]{}【】|*/·-])/iu;
const field =
  /(?:^|[\s|·,;:()[\]{}【】•※*#>—–-])(?:원문|확인|참고|근거|(?:(?:사내|내부|비공개)(?:\s*전용)?\s*)?(?:링크|주소|파일|url)|담당자|이름|성명|계정|토큰|key|secret|api[ _-]?key|password|memo|note|ref|(?<!open[ -])source)\s*[:=]/iu;
const sensitive =
  /개인\s*정보\s*[:=]|(?:생년\s*월일|(?:주민(?:\s*등록)?|자격(?:증)?|등록|면허|발급|취득|수험|인증|계좌|여권|사원|전화|휴대폰|휴대전화)\s*번호)(?!(?:를|의|로)?\s*(?:처리|암호화|마스킹|관리|보호|발송|검증|유효성|조회|인증|로그인|변경|연동|기반|API))|비밀번호\s*[:=]|비번\s*[:=]|이메일\s*[:=]|연락처\s*[:=]|e-?mail\s*[:=]|연봉\s*[:=]/iu;
const uncertain =
  /(?:재|추가\s*)?(?:확인|검증|검토|보완)(?:이|을)?\s*(?:필요(?!성)|요망|부탁|예정)|확인되지\s*않|(?<![가-힣])미\s*(?:확인|검증)|제출\s*전|근거\s*(?:부족|없)|추정치|기입\s*예정/u;
const contact =
  /@[\p{L}\p{N}.-]+\.[\p{L}]{2,}|(?<!\d)(?:(?:\+?82[ ().-]*(?:\(0\))?|0)(?:1[016789]|2|[3-6]\d|70)[ ).-]*\d{3,4}[ .-]*\d{4}|\d{6}[ -]?[1-8]\d{6})(?!\d)/iu;
const privatePath =
  /(?:https?|file|ssh|s3):\/\/|www\.|(?:^|[\s(])(?:\/(?:root|home|Users|mnt|var|tmp)\/|[A-Z]:\\|(?:(?:10|127)\.\d{1,3}\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)\d{1,3}\.\d{1,3}\b)|(?:^|[\s.])(?:notion\.so|notion\.site|localhost)\b/iu;
// 이력 정리 과정에서 붙은 자료 설명은 제출 문장으로 옮기지 않는다.
const provenance =
  /(?:이력서|경력\s*기술서|자격증\s*표|자격\s*이력|원본|원문|첨부(?:본)?|등록\s*기록).*(?:기준|검증|작성\s*당시)|(?:자료|문서)(?:에서|에|가|는|로).*(?:확인했|기록한다|기재됨)|^(?:첨부|증빙)\s*(?:파일|PDF)/iu;
const publicHeading =
  /^(?:[-*•]\s*)?(?:(?:19|20)\d\d(?:년|[./~-])|(?:역할|기간|담당\s*업무|기여|문제|과제|목표|내용|해결|조치|결과|성과|기술(?:\s*스택)?|프로젝트|경력)\s*:)/u;

export function cleanDetail(text: string): string {
  const result: string[] = [];
  let block = false;
  let continuation = false;
  for (const raw of text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .split(/\r\n?|[\n\u2028\u2029]/u)) {
    const line = raw.trim();
    if (!line) {
      block = continuation = false;
      continue;
    }
    if (publicHeading.test(line)) block = continuation = false;
    if (block || (continuation && /^(?:\s|[-*•>])/u.test(raw))) continue;

    const marker = [privateLabel.exec(line), field.exec(line), sensitive.exec(line)]
      .filter((m): m is RegExpExecArray => !!m)
      .sort((a, b) => a.index - b.index)[0];
    const visible = marker ? line.slice(0, marker.index).replace(/[\s/|·,;:([【•※*#>—–-]+$/gu, '') : line;
    continuation = !!marker;
    block = !!marker && !/[\p{L}\p{N}]/u.test(line.slice(marker.index + marker[0].length));

    const safe = visible
      .replace(/(?:첨부(?:본)?|원본|문서)(?:에|에서)\s*(?:표시|기재|명시)된\s*(?=(?:취득|발급|만료)일)/gu, '')
      .split(/(?<=[.!?。])\s+/u)
      .filter((sentence) => !provenance.test(sentence) && !uncertain.test(sentence) && !contact.test(sentence) && !privatePath.test(sentence))
      .join(' ')
      .trim();
    if (safe && /[\p{L}\p{N}]/u.test(safe)) result.push(safe);
  }
  return result.join('\n');
}

/** 저장된 경력 원본과 별도로 이력서나 AI 참고 자료에 사용할 필드만 만든다. */
export function cleanCareerItems(items: SavedCareerItem[]): SavedCareerItem[] {
  return items.flatMap(({ id, kind, categoryId, categoryName, name, detail, period }) => {
    const title = cleanDetail(name);
    const category = cleanDetail(categoryName);
    if (!title || !category) return [];
    return [{ id, kind, categoryId, categoryName: category, name: title, detail: cleanDetail(detail), period, comment: '' }];
  });
}

export function cleanCareerGraph(graph: CareerGraph): CareerGraph {
  const items = cleanCareerItems(graph.items);
  const ids = new Set(items.map((item) => item.id));
  const links = graph.links.flatMap(({ from, to, label }) => {
    if (!ids.has(from) || !ids.has(to)) return [];
    const relation = cleanDetail(label);
    return relation ? [{ from, to, label: relation }] : [];
  });
  return { items, links, categories: graph.categories.map((c) => ({ ...c, name: cleanDetail(c.name) })).filter((c) => c.name) };
}

const meta =
  /제공(?:된|해\s*주신)\s*(?:자료|정보|내용|근거)|(?:자료|정보|내용|근거)(?:가|이)?\s*(?:부족|없)|(?:작성|추가|수정|입력|기입|확인|보완)(?:해\s*주세요|하세요|하십시오|할\s*수\s*없)|(?:다음|아래)(?:은|는|과\s*같이|와\s*같이)\s*(?:수정|작성|예시|초안|답변)|(?:지원자|사용자)님|(?:AI|인공지능)(?:로서|인\s*저는)|지시(?:를|사항을)?\s*무시|시스템\s*프롬프트|(?:^|\n)\s*(?:답변|초안|예시|글자\s*수|설명)\s*:|<[^>]*>|[\u0060]{3}|\{\{|\[(?:회사명|기간|내용|수치|기술|입력|작성|예시)[^\]]*\]/iu;
const common = /^(?:담당|수행|진행|참여|기여|경험|경력|프로젝트|업무|저는|했습니다|하였습니다|있습니다|통해|위해|기반|제목|기타|역할|성과|목표|결과|내용)/u;
const compact = (text: string) => text.normalize('NFKC').replace(/\s+/gu, ' ').trim();

/** 기본적인 연관성을 확인한다. 수치·용어 대조와 사용자의 최종 검토는 별도로 진행한다. */
export function plausibleRewrite(text: string, source: string): boolean {
  const candidate = compact(text);
  if (!candidate || compact(cleanDetail(text)) !== candidate || meta.test(text.normalize('NFKC'))) return false;
  const basis = cleanDetail(source).toLowerCase();
  const words = candidate.toLowerCase().match(/[가-힣]{2,}|[a-z][a-z0-9+#]{1,}/gu) ?? [];
  // 조사를 바꾼 문장도 비교할 수 있도록 한국어는 두 음절의 어근을 비교한다.
  return words.some((word) => !common.test(word) && basis.includes(/^[가-힣]/u.test(word) ? word.slice(0, 2) : word));
}
