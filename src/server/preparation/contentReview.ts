import type { JobPosting } from '../../shared/job.js';
import type { ContentReview, ReviewFinding, SubmissionReview } from '../../shared/preparation.js';
import type { Resume, Section, SectionKind } from '../../shared/resume.js';
import { alternativeGroups, BASE_TERMS, matchingEvidence, matchingTerms, parseHardMinYears, resumeYears } from '../jobs/fit.js';
import { postingLines } from '../jobs/posting.js';
import { cleanDetail } from './clean.js';

type Job = Pick<JobPosting, 'description' | 'experience' | 'title'>;
type Document = { data: Resume; documentType: string };
type Pdf = Pick<SubmissionReview, 'origin' | 'text'>;
type Location = Pick<ReviewFinding, 'location' | 'page' | 'entryId' | 'itemId'>;
type Line = Location & { text: string };
type Entry = { kind: SectionKind | 'pdf'; heading?: Line; lines: Line[]; project?: Section };

const compact = (s: string) => s.normalize('NFKC').replace(/\s/gu, '').toLowerCase();
const shorten = (s: string) => (s.length > 90 ? `${s.slice(0, 89)}…` : s);
const abstractTitle =
  /^(?:주요|핵심|다양한|새로운|지속적인|성공적인|혁신적인|나의|업무|직무|관련|프로젝트|기술|주요업무|업무효율성|개인|팀|기타|경력|성과|도전과|열정과|협업과|성장을위한|끊임없는|시스템|서비스){0,3}(?:프로젝트|경험|업무|업무경험|개선|고도화|담당업무|역할|성과|결과|역량|성장|도전|문제해결|경력사항|기여|성공사례|활동|내용|사례|기타|제목없음)\d*$/u;
const memo =
  /(?:^|[\s·|/([【*※-])(?:(?:개인|관리|내부|비공개|작성|면접)\s*(?:메모(?!리)|노트|코멘트|참고)|(?:근거\s*자료|메모|자료\s*출처|출처|원문\s*위치|증빙\s*링크|검토\s*의견|코멘트|비공개)\s*[:：·\]】]|TODO\b|FIXME\b|(?:수치|근거|사실|재|추가)\s*확인\s*(?:필요|예정)|제출\s*(?:제외|금지)|작성\s*예정|\[(?:수치|내용|회사명|기간|입력|작성)\])/iu;
const action =
  /구축|설계|구현|작성|개발(?!자)|도입|자동화|정의|분석|조율|협의|의견을\s*모|검증|운영|대응|처리|전환|적용|배포|수정|정리|분리|통합|수집|실험|기획|설치|비교|조사|교체|선정|연결|제작|추적|변경|테스트|교육|조정|재현|추가|이관|관리|제안|찾아|바꿨|만들|나눴|나누|고쳤|고쳐|\b(?:implemented|built|developed|deployed|migrated|designed)\b/iu;
const result =
  /단축|절감|감소|증가|향상|달성|해결|예방|해소|감축|제거|방지|완화|개선(?:했|하였|됨|되었|됐)|(?:줄|늘|낮|높|없)\S{0,3}(?:였|었|앴|췄|어들|아졌)|줄임|없어졌|사라졌|막았|재발하지|가능해졌|할\s*수\s*있(?:게|었)|\d\s*(?:%|건|초|분|시간|일|회|원|ms)?\s*(?:→|->|에서)\s*\d|\b(?:increased|reduced|improved)\b/iu;
// 작업 결과를 숫자 대신 사용자의 달라진 동작이나 실제 출시·도입 상태로 설명하기도 한다.
const outcomeInUse =
  /(?:사용|활용|조회|확인|다운로드|배포|신청|실행|선택|검색|변경|복구|이용)할\s*수\s*있(?:습|다|도록)|(?:쓸|볼|받을|되돌릴)\s*수\s*있(?:게|습|다|도록)|직접\s*.{0,45}(?:할\s*수\s*있도록|하도록\s*(?:변경|수정|바꿨))|(?:새\s*버전|서비스|제품|기능)(?:을|를)?\s*출시(?!\s*(?:예정|계획|준비|목표|전|하려))|현재.{0,36}에서\s*(?:사용|활용)(?:\s*중|합|하|됩|되|[.。]|$)|(?:시간|기간)(?:이|은|도)?\s*(?:더\s*)?짧아졌/u;
const detailed = /경력\s*기술서|포트폴리오|portfolio/iu;

function describesOneProject(section: Section, documentType: string) {
  if (!detailed.test(documentType) || section.entries.length < 2 || !['projects', 'custom', 'experience'].includes(section.kind)) return false;
  // 일반 프로젝트 목록과 개별 재직 기간이 있는 회사 목록은 서로 다른 사례다.
  if (section.entries.filter((entry) => entry.period?.trim()).length > 1) return false;
  const title = compact(section.title);
  const generic =
    /^(?:주요|대표|수행|참여|진행|전체)?(?:프로젝트|사례|경력|경험|업무|포트폴리오|projects?|experience)(?:목록|사항|이력|경험|기술서|소개)?$/u.test(title);
  if (title && !generic) return true;
  return (
    section.entries.filter((entry) => /^(?:문제(?:정의)?|배경|과제|설계|구현|배포|적용|성과|결과|운영결과|개선효과)$/u.test(compact(entry.title))).length >= 2
  );
}

// PDF에서는 표의 열 구분이 공백으로 추출되기도 한다. 기술 목록은 언급으로만 인정한다.
const technology =
  /^(?:(?:기술(?:\s*스택)?|사용\s*(?:기술|도구)|개발\s*환경|도구|tools?|tech\s*stack)\s*[:：·-]|[가-힣 ]{1,15}\s+(?:[a-z][a-z0-9 +#./-]{0,30}[,·、]\s*){2}[a-z][a-z0-9 +#.,·、/-]*$)/iu;
const ending = /(?:습니다|입니다|였다|했다|한다|예요|했어요)[.!?]?$/u;
const measure = /\d(?:[.,]\d+)?\s*(?:%|건|회|시간|일|분|초|원|배|명|ms\b|[km]b\b)/iu;

function listing(text: string) {
  if (technology.test(text) || ending.test(text)) return false;
  const parts = text.split(/[,·、|]|\s+\/\s+/u);
  return parts.length >= 3 && parts.every((part) => part.trim() && part.trim().length <= 22 && !/[.!?]|(?:했고|하며|하고|해서|하여)\s*$/u.test(part));
}

function workEntries(doc: Document, pdf?: Pdf): Entry[] {
  if (pdf?.origin === 'submission') {
    // 업로드한 파일은 편집본과 다를 수 있다. 편집본의 제목과 본문은 근거로 섞지 않는다.
    return pdf.text.map((page, index) => ({
      kind: 'pdf',
      lines: page
        .split(/\r?\n/u)
        .map((text, line) => ({ text: text.trim(), page: index + 1, location: `추출 본문 ${line + 1}행` }))
        .filter((row, i, rows) => row.text && !(i === rows.length - 1 && /(?:^|\s)\d{1,3}\s*\/\s*\d{1,3}$/.test(row.text) && !memo.test(row.text))),
    }));
  }
  const pages = pdf?.text.map(compact);
  function pageOf(text: string) {
    const key = compact(text);
    if (!pages || key.length < 4) return;
    const page = pages.findIndex((p) => p.includes(key));
    if (page >= 0 && pages.findLastIndex((p) => p.includes(key)) === page) return page + 1;
  }
  const entries: Entry[] = [];
  if (doc.data.basics.headline) {
    const text = doc.data.basics.headline;
    entries.push({ kind: 'summary', lines: [{ text, location: '상단 소개', page: pageOf(text) }] });
  }
  for (const section of doc.data.sections) {
    const project = describesOneProject(section, doc.documentType) ? section : undefined;
    for (const [index, entry] of section.entries.entries()) {
      const label = `${shorten(cleanDetail(section.title)) || '문서'} · ${index + 1}번 항목`;
      const heading = { entryId: section.kind === 'projects' ? entry.id : undefined, location: `${label} 제목`, text: entry.title, page: pageOf(entry.title) };
      const body = entry.text ? [entry.text, ...entry.bullets] : entry.bullets;
      const lines: Line[] = body.map(({ id, text }, n) => ({
        entryId: entry.id,
        itemId: id,
        text: text.trim(),
        page: pageOf(text),
        location: `${label} · 문장 ${n + 1}`,
      }));
      if (entry.subtitle) lines.unshift({ text: entry.subtitle, location: `${label} 부제`, page: pageOf(entry.subtitle) });
      entries.push({ kind: section.kind, heading, lines, project });
    }
  }
  return entries;
}

function quote(line: Line): Location & { excerpt?: string } {
  const { text, ...location } = line;
  if (memo.test(text)) return location;
  const excerpt = cleanDetail(text).replace(/\s+/gu, ' ');
  return excerpt ? { ...location, excerpt: shorten(excerpt) } : location;
}

function checkLanguage(line: Line, narrative: boolean): ReviewFinding | undefined {
  const text = line.text.normalize('NFKC').replace(/\p{Cf}/gu, '');
  const finding = (code: string, reason: string, suggestion: string): ReviewFinding => ({ ...quote(line), perspective: 'language', code, reason, suggestion });
  if (memo.test(text)) {
    const { location, entryId, itemId, page } = line;
    return {
      location,
      entryId,
      itemId,
      page,
      perspective: 'language',
      code: 'memo',
      reason: '제출 문장에 작성용 메모나 확인 표시가 남아 있습니다.',
      suggestion: '확인할 내용은 경력 코멘트로 옮기고, 검증한 사실만 본문에 남겨 주세요.',
    };
  }
  if (!narrative || !/[가-힣]/u.test(text) || technology.test(text)) return;
  if (/(?:에\s*대한.{1,45}){2}|(?:에\s*있어서|을\s*통하여|를\s*통하여|되어지(?:다|게|고)|되어졌)/u.test(text))
    return finding(
      'indirect-phrasing',
      '조사가 겹치거나 동사가 길어져 누가 무엇을 했는지 늦게 드러납니다.',
      '작업 대상을 동사 앞에 두세요. ‘오류에 대한 분석을 수행했습니다’는 ‘오류를 분석했습니다’로 줄일 수 있습니다.',
    );
  if (
    /(?:개발|운영|관리|설계|구축|개선|고도화|분석|최적화|자동화|모니터링|기획|대응|체계|정책|효율화|검증)(?:\s+(?:개발|운영|관리|설계|구축|개선|고도화|분석|최적화|자동화|모니터링|기획|대응|체계|정책|효율화|검증)){3,}(?:[.。]|$)/u.test(
      text,
    )
  )
    return finding(
      'noun-chain',
      '작업 이름이 길게 이어져 어떤 일을 맡았는지 한 번에 읽기 어렵습니다.',
      '직접 한 작업을 동사로 끝맺고, 이어서 적용 대상과 방법을 적어 주세요.',
    );
  if (listing(text))
    return finding(
      'noun-list',
      '이름이나 업무가 나열되어 각 항목에서 한 일을 알기 어렵습니다.',
      '가장 중요한 작업을 하나 골라 무엇을 어떻게 바꿨는지 동사로 설명해 주세요. 도구 이름만 모았다면 기술 항목으로 옮겨 주세요.',
    );
  if (/(?:했습니다|하였습니다|습니다|입니다)[.!?]/u.test(text) && /(?:했다|였다|한다|했어요|했죠|했음|했답니다)[.!?](?:\s|$)/u.test(text))
    return finding('mixed-ending', '같은 문단에 서로 다른 종결 표현이 섞여 있습니다.', '문단 안의 서술을 ‘했습니다’처럼 같은 높임말로 맞춰 주세요.');
  if (/(?:진행|수행|실시)(?:을|를)?\s*(?:진행|수행|실시)|(?:수행|진행)을?\s*통해.{0,24}(?:수행|진행)했/u.test(text))
    return finding(
      'repetition',
      '‘진행’이나 ‘수행’이라는 표현이 겹칩니다.',
      '작업 자체를 동사로 바꿔 주세요. ‘분석을 진행했습니다’는 ‘분석했습니다’로 줄일 수 있습니다.',
    );
  const sentence = text
    .split(/(?<=[.!?。])\s+|\n+/u)
    .find((part) => part.length >= 110 && (part.match(/(?:하고|하여|해서|하며|했으며|했지만|으며|했고|했고요|통해|때문에)\s/gu)?.length ?? 0) >= 3);
  if (sentence)
    return finding(
      'long-sentence',
      '한 문장에 여러 단계가 이어져 핵심 작업이 묻힙니다.',
      '직접 한 조치를 먼저 끝맺고, 그 뒤에 확인한 결과를 다음 문장으로 나눠 주세요.',
    );
}

function checkWork(lines: Line[], kind: SectionKind | 'pdf'): ReviewFinding | undefined {
  const body = lines.filter((l) => l.text && !technology.test(l.text) && !listing(l.text) && !memo.test(l.text));
  const text = body.map((l) => l.text).join('\n');
  if (!body.length || !/[가-힣]/u.test(text)) return;
  const outcome = body.find((l) => result.test(l.text) || outcomeInUse.test(l.text));
  if (
    kind === 'projects' &&
    body.length === 1 &&
    /(?:에\s*참여|업무를?\s*(?:담당|수행)|에\s*기여)(?:했|하였)습니다[.]?$/u.test(text) &&
    text.length < 50 &&
    !outcome
  ) {
    return {
      ...quote(body[0]),
      perspective: 'practitioner',
      code: 'role-only',
      reason: '참여한 사실은 있지만 맡은 작업의 범위가 보이지 않습니다.',
      suggestion: '직접 결정하거나 구현한 한 가지를 골라, 맡은 부분과 다른 팀원이 맡은 부분을 구분해 주세요.',
    };
  }
  const concrete = body.find((l) =>
    action.test(
      l.text.replace(
        /(?:운영|분석|개발|배포|관리|처리|대응|수집|검증|테스트)\s*(?:시간|비용|건수|성공률|효율|기간|횟수|속도|오류|실패율|지연|품질|효율성|공수)/gu,
        '',
      ),
    ),
  );
  if (!concrete && outcome && (measure.test(text) || kind === 'projects')) {
    return {
      ...quote(outcome),
      perspective: 'practitioner',
      code: 'missing-action',
      reason: '결과에 이르기까지 본인이 한 조치를 찾기 어렵습니다.',
      suggestion: '변경한 대상과 적용한 방법을 앞에 적어 주세요. 팀 성과라면 직접 맡은 부분을 구분해 주세요.',
    };
  }
  // 회사별 담당 업무를 요약하는 경력란에는 매번 별도 성과를 요구하지 않는다.
  if (concrete && !outcome && ((kind === 'projects' && text.length >= 12) || (kind === 'custom' && text.length >= 45))) {
    return {
      ...quote(concrete),
      perspective: 'practitioner',
      code: 'missing-effect',
      reason: '실행한 작업은 보이지만 적용 뒤 무엇이 달라졌는지 드러나지 않습니다.',
      suggestion: '적용 전후의 차이나 검증 결과를 덧붙여 주세요. 측정값이 없으면 사용자가 할 수 있게 된 일이나 사라진 수작업을 설명해 주세요.',
    };
  }
  if (outcome && !measure.test(text) && /(?:크게|현저히|획기적으로|대폭|비약적으로|상당히)\s*(?:개선|향상|절감|단축|감소|증가|낮|높|줄)/u.test(outcome.text))
    return {
      ...quote(outcome),
      perspective: 'practitioner',
      code: 'vague-effect',
      reason: '변화의 크기를 평가하는 표현만 있고 비교 기준이 보이지 않습니다.',
      suggestion: '강조 표현을 빼고 어떤 작업이 달라졌는지 적어 주세요. 수치가 있다면 비교 기간과 단위도 밝혀 주세요.',
    };
}

function inspectRequirements(doc: Document, job: Job, entries: Entry[], review: ContentReview, add: (finding: ReviewFinding) => void) {
  if (/자기소개서|자소서|포트폴리오|cover\s*letter|portfolio/iu.test(doc.documentType)) return;
  const requirements = new Set(
    postingLines(job.description)
      .filter((l) => l.kind === 'required' || (l.kind === 'other' && /^경력\s*\d+(?:\.\d+)?\s*년\s*이상[.!]?$/u.test(l.text)))
      .map((l) => l.text),
  );
  if (job.experience && !/우대|preferred/iu.test(job.experience) && parseHardMinYears(job.experience)) requirements.add(job.experience);
  if (!requirements.size) return;
  const relevant = [...requirements].slice(0, 40);
  const vocabulary = matchingTerms(relevant.join('\n'), BASE_TERMS).filter((t) => !['고객', '운영', '기획', '추천'].includes(t.name));
  const evidence = entries.flatMap((entry) => {
    const lines = entry.heading ? [entry.heading, ...entry.lines] : entry.lines;
    const actual = lines.filter((l) => l.text && !memo.test(l.text));
    const body = actual.filter((l) => !technology.test(l.text) && !listing(l.text));
    const work = ['projects', 'experience', 'custom', 'pdf'].includes(entry.kind) && body.some((l) => l !== entry.heading && action.test(l.text));
    return actual.map((line) => ({ line, kind: entry.kind, work: work && (entry.kind !== 'pdf' || action.test(line.text)) && body.includes(line) }));
  });
  const mentioned = new Map<string, Line>();
  const applied = new Set<string>();
  const certified = new Set<string>();
  for (const { line, kind, work } of evidence) {
    const direct = matchingTerms(line.text, vocabulary);
    if (work) for (const term of matchingEvidence(line.text, vocabulary, direct)) applied.add(term.name);
    for (const term of direct) {
      if (!mentioned.has(term.name)) mentioned.set(term.name, line);
      if (
        (kind === 'certifications' || (kind === 'pdf' && /자격증|기사|certified/iu.test(line.text))) &&
        !/미취득|미보유|취득\s*예정|준비\s*중/u.test(line.text)
      )
        certified.add(term.name);
    }
  }
  // 별도 제출 PDF나 부속 서류에 편집본의 경력 기간을 대입하지 않는다.
  const checkYears = review.source !== 'submission' && /이력서|r[eé]sum[eé]|\bcv\b/iu.test(doc.documentType);
  const documentedYears = checkYears ? resumeYears(doc.data) : null;
  let yearsReviewed = false;
  for (const [index, requirement] of relevant.entries()) {
    const terms = matchingTerms(requirement, vocabulary);
    const distinct = terms.filter((t) => !terms.some((other) => other.name.startsWith(`${t.name} `)));
    const groups = alternativeGroups(requirement, distinct);
    const credential = /자격증|기사|자격\s*보유|certified/iu.test(requirement);
    const evidenceTerms = credential ? certified : applied;
    const missing = distinct.filter(
      (term) => !evidenceTerms.has(term.name) && !groups.some((g) => g.includes(term) && g.some((t) => evidenceTerms.has(t.name))),
    );
    const years = checkYears ? parseHardMinYears(requirement) : null;
    if (!terms.length && !years) continue;
    review.requiredCount++;
    const where = `공고 필수요건 ${index + 1} · 경력 및 프로젝트`;
    if (years && !yearsReviewed && (documentedYears === null || documentedYears < years)) {
      yearsReviewed = true;
      add({
        perspective: 'recruiter',
        code: 'period',
        location: where,
        reason:
          documentedYears === null
            ? `공고에 경력 ${years}년 이상이 명시되어 있으나 경력 항목에서 근무 기간을 확인하기 어렵습니다.`
            : `공고는 경력 ${years}년 이상을 요구합니다. 이 문서의 경력 항목에서 확인한 근무 기간은 약 ${documentedYears}년입니다.`,
        suggestion:
          documentedYears === null
            ? '관련 직무의 시작 연월과 종료 연월 또는 재직 여부를 확인해 주세요.'
            : '빠진 경력이나 잘못 적은 근무 기간이 있는지 확인해 주세요. 인턴 경력은 제외하고 겹치는 기간은 한 번만 계산했습니다.',
      });
    }
    if (!missing.length) continue;
    const alternative = groups.some((g) => g.length === missing.length && g.every((t) => missing.includes(t)));
    const target = missing.find((t) => mentioned.has(t.name));
    const found = target && mentioned.get(target.name);
    const names = alternative ? missing.map((t) => t.name).join(' 또는 ') : missing.map((t) => t.name).join(', ');
    const absent = missing.filter((t) => !mentioned.has(t.name)).map((t) => t.name);
    add({
      ...(found ? quote(found) : { location: where }),
      perspective: 'recruiter',
      code: found ? 'listed-only' : 'requirement',
      reason: credential
        ? `필수요건 ‘${names}’의 취득 여부를 확인하기 어렵습니다.`
        : found
          ? `‘${target.name}’ 관련 경험을 구체적으로 설명한 문장을 찾기 어렵습니다.${!alternative && absent.length ? ` ‘${absent.join(', ')}’에 관한 설명도 보이지 않습니다.` : ''}`
          : `필수요건 ‘${names}’에 해당하는 근거를 이 문서에서 찾지 못했습니다.`,
      suggestion: credential
        ? '실제로 취득한 경우 자격 항목의 정식 명칭과 발급 기관을 확인해 주세요.'
        : '해당 경험이 있다면 경력이나 프로젝트에 적용 대상과 직접 한 일을 한 문장으로 연결해 주세요.',
    });
  }
}

export function reviewContent(doc: Document, job?: Job, pdf?: Pdf): ContentReview {
  const entries = workEntries(doc, pdf);
  const review: ContentReview = { findings: [], source: pdf?.origin ?? 'draft', requiredCount: 0 };
  const counts = { recruiter: 0, practitioner: 0, language: 0 };
  function add(finding: ReviewFinding) {
    if (counts[finding.perspective] >= 8) {
      review.truncated = true;
      return;
    }
    counts[finding.perspective]++;
    review.findings.push(finding);
  }
  if (job && entries.some((e) => e.heading?.text.trim() || e.lines.some((l) => l.text))) inspectRequirements(doc, job, entries, review, add);
  const seen = new Map<string, Line>();
  const cases = new Map<Entry | Section, Line[]>();
  for (const entry of entries) {
    const { kind, heading, lines } = entry;
    const narrative = kind === 'projects' || kind === 'experience' || kind === 'custom' || kind === 'pdf' || kind === 'summary';
    if (heading) {
      const notice = checkLanguage(heading, false);
      if (notice) add(notice);
      else if (
        !entry.project &&
        (kind === 'projects' || kind === 'custom') &&
        abstractTitle.test(compact(heading.text)) &&
        !/자기소개서|자소서/u.test(doc.documentType)
      )
        add({
          ...quote(heading),
          perspective: 'recruiter',
          code: 'generic-title',
          reason: '제목만 읽으면 어떤 대상에 기여했는지 알기 어렵습니다.',
          suggestion: '작업한 서비스나 업무의 이름과 핵심 변경 사항을 제목에 함께 적어 주세요.',
        });
    }
    for (const line of lines) {
      const notice = checkLanguage(line, narrative);
      if (notice) add(notice);
      if (!narrative || notice?.code === 'memo' || technology.test(line.text)) continue;
      for (const sentence of line.text.split(/(?<=[.!?。])\s+|\n+/u)) {
        const key = compact(sentence).replace(/[\p{P}]/gu, '');
        if (key.length < 18 || !/[가-힣]/u.test(key)) continue;
        const prior = seen.get(key);
        if (!prior) {
          seen.set(key, line);
          continue;
        }
        if (prior === line) continue;
        const where = `${prior.page ? `${prior.page}쪽 · ` : ''}${prior.location}`;
        add({
          ...quote({ ...line, text: sentence }),
          perspective: 'recruiter',
          code: 'duplicate',
          reason: `${where}에 같은 문장이 있습니다.`,
          suggestion: '한 곳에만 남기거나 두 경험에서 각각 담당한 결정과 결과가 어떻게 달랐는지 구분해 주세요.',
        });
        break;
      }
    }
    if (kind === 'projects' || kind === 'experience' || kind === 'pdf' || (kind === 'custom' && detailed.test(doc.documentType))) {
      const key = entry.project ?? entry;
      const group = cases.get(key);
      if (group) group.push(...lines);
      else cases.set(key, [...lines]);
    }
  }
  // 문체와 중복은 문장별로 살피되, 실제 조치와 효과는 같은 사례 안에서 한 번만 대조한다.
  for (const [scope, lines] of cases) {
    const finding = checkWork(lines, scope.kind);
    if (finding && !review.findings.some((f) => f.itemId && f.itemId === finding.itemId && f.code.startsWith('noun-'))) add(finding);
  }
  return review;
}
