// 공고와 이력서가 맞는 정도 (LLM 없이 코드로 계산).
// 경력 연차 판별은 based on chaeyong-ops (experience-band.mjs), MIT.
import type { Resume } from '../../shared/resume.js';
import { postingLines } from './posting.js';

export interface Term {
  /** 화면에 보일 이름 */
  name: string;
  /** 'latin': 대소문자 무시 + 단어 경계, 'exact': 대소문자까지 맞아야 함, 'ko': 공백 무시 부분 문자열 */
  kind: 'latin' | 'exact' | 'ko';
  patterns: string[];
}

const latin = (name: string, ...aliases: string[]): Term => ({ name, kind: 'latin', patterns: [name, ...aliases] });
const ko = (name: string, ...aliases: string[]): Term => ({ name, kind: 'ko', patterns: [name, ...aliases] });

/** 기본 용어 사전. 이력서의 기술 섹션에서 뽑은 용어가 여기에 더해진다. */
export const BASE_TERMS: Term[] = [
  ko('사용자 인터뷰', '사용자 조사', 'userinterview'),
  ko('사용자 흐름', '가입 흐름', 'userflow', 'onboardingflow'),
  ko('온보딩', 'onboarding'),
  ko('디자인 시스템', 'designsystem'),
  ko('프로토타입', 'prototype', 'prototyping'),
  // 언어
  latin('Java'),
  latin('Kotlin'),
  latin('Python'),
  latin('JavaScript'),
  latin('TypeScript'),
  latin('Ruby'),
  latin('PHP'),
  latin('Rust'),
  latin('Scala'),
  latin('Swift'),
  latin('Objective-C'),
  latin('Dart'),
  latin('C++'),
  latin('C#'),
  latin('Elixir'),
  { name: 'Go', kind: 'exact', patterns: ['Go', 'Golang', 'golang'] },
  // 백엔드
  latin('Spring Boot'),
  latin('Spring'),
  latin('Spring Batch'),
  latin('JPA'),
  latin('Hibernate'),
  latin('QueryDSL'),
  latin('Node.js', 'NodeJS'),
  latin('NestJS'),
  latin('Express'),
  latin('Django'),
  latin('FastAPI'),
  latin('Flask'),
  latin('Rails', 'Ruby on Rails'),
  latin('Laravel'),
  latin('.NET'),
  latin('gRPC'),
  latin('GraphQL'),
  latin('REST', 'RESTful'),
  latin('MSA'),
  latin('Microservices'),
  // 데이터 저장소·메시징
  latin('MySQL'),
  latin('PostgreSQL', 'Postgres'),
  latin('Oracle'),
  latin('MariaDB'),
  latin('MongoDB'),
  latin('Redis'),
  latin('Elasticsearch'),
  latin('OpenSearch'),
  latin('DynamoDB'),
  latin('Cassandra'),
  latin('Kafka'),
  latin('RabbitMQ'),
  latin('SQS'),
  latin('SQL'),
  latin('NoSQL'),
  // 클라우드·인프라
  latin('AWS'),
  latin('GCP'),
  latin('Azure'),
  latin('Docker'),
  latin('Kubernetes', 'k8s', '쿠버네티스'),
  latin('Helm'),
  latin('CKA'),
  latin('CKAD'),
  latin('CKS'),
  latin('Istio'),
  latin('Linkerd'),
  ko('서비스 메시', '서비스 메쉬', 'Service Mesh'),
  latin('Envoy'),
  latin('API Gateway', 'API 게이트웨이'),
  latin('AI Gateway', 'AI 게이트웨이'),
  latin('GitLab Runner'),
  latin('GitLab CI', 'GitLab CI/CD'),
  latin('FluxCD', 'Flux CD'),
  latin('Argo Workflows'),
  latin('OpenTofu'),
  latin('CloudFormation'),
  latin('Vault'),
  latin('GitOps'),
  latin('IaC', 'Infrastructure as Code'),
  latin('OpenTelemetry'),
  latin('Loki'),
  latin('Kustomize'),
  latin('Terraform', '테라폼'),
  latin('Ansible'),
  latin('Linux'),
  latin('Nginx'),
  latin('Jenkins'),
  latin('GitHub Actions'),
  latin('ArgoCD', 'Argo CD'),
  latin('CI/CD', 'CI / CD'),
  latin('Prometheus'),
  latin('Grafana'),
  latin('Datadog'),
  latin('ECS'),
  latin('EKS'),
  latin('GKE'),
  latin('AKS'),
  latin('Lambda'),
  // 프론트·모바일
  latin('React'),
  latin('Next.js', 'NextJS'),
  latin('Vue', 'Vue.js'),
  latin('Nuxt'),
  latin('Angular'),
  latin('Svelte'),
  latin('Redux'),
  latin('HTML'),
  latin('CSS'),
  latin('Tailwind'),
  latin('Webpack'),
  latin('Vite'),
  latin('iOS'),
  latin('Android'),
  latin('Flutter'),
  latin('React Native'),
  latin('SwiftUI'),
  latin('Jetpack Compose'),
  // 데이터·AI
  latin('Spark'),
  latin('Hadoop'),
  latin('Airflow'),
  latin('BigQuery'),
  latin('Snowflake'),
  latin('dbt'),
  latin('Tableau'),
  latin('Pandas'),
  latin('TensorFlow'),
  latin('PyTorch'),
  latin('scikit-learn'),
  latin('LLM'),
  latin('RAG'),
  latin('NLP'),
  latin('OpenAI'),
  latin('LangChain'),
  // 협업·기타
  latin('Git'),
  latin('Jira'),
  latin('Figma'),
  latin('TDD'),
  latin('DDD'),
  latin('JUnit'),
  latin('Jest'),
  latin('Playwright'),
  latin('Unity'),
  latin('Unreal'),
  // 한국어 용어
  ko('정보처리기사'),
  ko('백엔드'),
  ko('프론트엔드'),
  ko('풀스택'),
  ko('데브옵스'),
  ko('인프라'),
  ko('클라우드'),
  ko('보안'),
  ko('데이터 분석'),
  ko('데이터 엔지니어링', '데이터 엔지니어'),
  ko('데이터 파이프라인'),
  ko('머신러닝'),
  ko('딥러닝'),
  ko('인공지능'),
  ko('추천'),
  ko('검색'),
  ko('결제'),
  ko('정산'),
  ko('핀테크'),
  ko('커머스'),
  ko('물류'),
  ko('광고'),
  ko('게임'),
  ko('대용량', '대규모 트래픽'),
  ko('트래픽'),
  ko('마이크로서비스'),
  ko('배치'),
  ko('모니터링'),
  ko('장애 대응'),
  ko('테스트 코드'),
  ko('코드 리뷰'),
  ko('성능 개선', '성능 최적화'),
  ko('아키텍처'),
  ko('API 설계'),
  ko('서비스 기획'),
  ko('기획'),
  ko('프로덕트'),
  ko('마케팅'),
  ko('그로스'),
  ko('브랜딩'),
  ko('콘텐츠'),
  ko('디자인'),
  latin('UX'),
  latin('UI'),
  ko('영업'),
  ko('고객'),
  ko('운영'),
  ko('회계'),
  ko('재무'),
  ko('인사'),
  ko('채용'),
  ko('법무'),
];

const LATIN_CHAR = /[A-Za-z0-9]/;
const HANGUL = /[가-힣]/;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const squash = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

function termRegex(pattern: string, caseSensitive: boolean): RegExp {
  const body = escapeRe(pattern).replace(/\\? /g, '\\s*');
  // 단어 경계: 앞뒤가 영문/숫자가 아니어야 한다. 한글 조사("Java를")는 경계로 친다.
  // 끝이 +, #처럼 기호면 그 뒤 경계만 본다.
  const pre = LATIN_CHAR.test(pattern[0]!) ? '(?<![A-Za-z0-9])' : '(?<![A-Za-z0-9.])';
  const post = LATIN_CHAR.test(pattern[pattern.length - 1]!) ? '(?![A-Za-z0-9])' : '(?![A-Za-z0-9+#])';
  return new RegExp(pre + body + post, caseSensitive ? 'u' : 'iu');
}

// ‘광고 플랫폼의 서버 운영’에서 제품 분야를 지원자의 직무 요건으로 간주하지 않는다.
const domains = new Set(['커머스', '마케팅', '광고', '게임', '물류', '핀테크']);
const productContext =
  /(?:이?커머스|마케팅|광고|게임|물류|핀테크)(?:[ \t]+(?:AI|마케팅|광고|추천|모바일|온라인)){0,3}[ \t]*(?:서비스|플랫폼|시스템|제품)(?:의|에서|에\s*필요한|[을를]\s*위한)/giu;

function matcher(term: Term): (text: string, squashed: string) => boolean {
  // 단어 사이의 공백을 지우면 ‘줄인 사례’도 인사가 된다. 채용 공지 역시 직무가 아니다.
  if (term.name === '서비스 메시') return (text) => /서비스\s*메(?:시(?!지)|쉬)|\bservice\s*mesh\b/iu.test(text);
  if (domains.has(term.name)) return (text, sq) => sq.includes(term.name) && squash(text.replace(productContext, '')).includes(term.name);
  if (term.name === '인사') return (text) => /인사(?!례|업|이[트드])/.test(text);
  if (term.name === '채용')
    return (text) =>
      /채용(?!\s*(?:공고|페이지|안내|절차|과정|일정|전형|정보|사이트|문의|링크|중|입니다|이에요|예요|이다|합니다|하고\s*있|시(?:\s|$))(?!\s*(?:운영|개발|기획|담당|구축|설계|관리|개선)))/.test(
        text,
      );
  if (term.kind === 'ko') {
    const keys = term.patterns.map(squash);
    return (_t, sq) => keys.some((k) => sq.includes(k));
  }
  const res = term.patterns.map((p) => termRegex(p, term.kind === 'exact'));
  return (t) => res.some((r) => r.test(t));
}

export function matchingTerms(text: string, terms: readonly Term[]): Term[] {
  const squashed = squash(text);
  return terms.filter((term) => matcher(term)(text, squashed));
}

// 실제 도구를 사용한 문장은 상위 기술의 근거가 된다. 역방향 추론이나 자격증·AI 문장의 사실 검증에는 쓰지 않는다.
export function matchingEvidence(text: string, terms: readonly Term[], direct = matchingTerms(text, terms)): Term[] {
  if (
    direct.length === terms.length ||
    !/구축|설계|구성|구현|작성|개발|배포|관리|운영|업그레이드|자동화|적용|연동|도입|전환|실행|deploy|built|managed|migrat|operat|implement/iu.test(text) ||
    /미사용|예정|계획|검토\s*중|하지\s*않|경험\s*없|준비\s*중|미도입/u.test(text)
  )
    return direct;
  const matched = new Set(direct);
  for (const term of terms) {
    if (matched.has(term)) continue;
    if (term.name === '클라우드' && /\b(?:AWS|Azure|GCP|EKS|GKE|AKS|Amazon Web Services|Google Cloud)\b/iu.test(text)) matched.add(term);
    if (term.name === '서비스 메시' && /\b(?:Istio|Linkerd)\b/iu.test(text)) matched.add(term);
    if (term.name === 'IaC' && /(?:\b(?:Terraform|CloudFormation|Pulumi|OpenTofu)\b|테라폼)/iu.test(text)) matched.add(term);
    if (term.name === 'Kubernetes' && /\b(?:EKS|GKE|AKS)\b/iu.test(text)) matched.add(term);
    if (term.name === 'CI/CD' && /\bCI\b[^.!?\n]{0,45}\bCD\b/iu.test(text) && /배포|자동화|파이프라인|연동|pipeline|deploy/iu.test(text)) matched.add(term);
  }
  return terms.filter((term) => matched.has(term));
}

// 명시적으로 하나를 고르는 기술 목록만 묶는다. 'AWS, GCP' 같은 단순 나열은 각각 비교한다.
export function alternativeGroups(text: string, terms: Term[]): Term[][] {
  if (!/(?:또는|혹은|\bor\b|중\s*(?:한|하나|1))/i.test(text)) return [];
  const choices =
    /\b[A-Za-z][\w+#.-]{0,30}(?:\s*(?:또는|혹은|\bor\b)\s*[A-Za-z][\w+#.-]{0,30})+|\b[A-Za-z][\w+#.-]{0,30}(?:\s*[,/·]\s*[A-Za-z][\w+#.-]{0,30}){1,12}\s*중\s*(?:한|하나|1)/gi;
  return [...text.matchAll(choices)].map(([group]) => matchingTerms(group, terms)).filter((group) => group.length > 1);
}

export function matchesCareerName(text: string, name: string): boolean {
  if (name.length < 2) return false;
  return matchingTerms(text, [HANGUL.test(name) ? ko(name) : latin(name)]).length > 0;
}

/** 이력서 전체 문장을 한 덩어리 텍스트로. */
export function resumeText(resume: Resume): string {
  const parts: string[] = [resume.basics.headline ?? ''];
  for (const s of resume.sections) {
    parts.push(s.title);
    for (const e of s.entries) {
      parts.push(e.title, e.subtitle ?? '');
      if (e.text) parts.push(e.text.text);
      for (const link of e.connections ?? []) parts.push(link.from, link.label, link.to);
      for (const b of e.bullets) parts.push(b.text);
    }
  }
  return parts.filter(Boolean).join('\n');
}

/** 기술 섹션 문장을 쉼표 등으로 나눠 용어로 만든다. "AWS(ECS, RDS)" → AWS, ECS, RDS */
export function resumeSkillTerms(resume: Resume): Term[] {
  const out: Term[] = [];
  for (const s of resume.sections) {
    if (s.kind !== 'skills' && s.kind !== 'certifications') continue;
    for (const e of s.entries) {
      const texts = s.kind === 'certifications' ? [e.title] : [e.title, e.text?.text ?? '', ...e.bullets.map((b) => b.text)];
      for (const t of texts) {
        for (const raw of t.split(/[,/·|()[\]\n;:]+/)) {
          const token = raw.trim().replace(/^[-•*]\s*/, '');
          if (token.length < 2 || token.length > 30 || /^(?:CI|CD)$/i.test(token)) continue;
          out.push(HANGUL.test(token) ? ko(token) : latin(token));
        }
      }
    }
  }
  return out;
}

export function vocabulary(resume: Resume): Term[] {
  const seen = new Set<string>();
  const out: Term[] = [];
  for (const t of [...BASE_TERMS, ...resumeSkillTerms(resume)]) {
    const key = squash(t.name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

// ---- 경력 연차 ----

/** 공고 문구에서 최소 경력 연차를 찾는다. 없으면 null. (chaeyong-ops parseKoreanHardMinYears) */
export function parseHardMinYears(text: string): number | null {
  const s = text.normalize('NFKC');
  const plus = s.match(/(\d+(?:\.\d+)?)\s*년\s*이상/);
  if (plus) return Number(plus[1]);
  const range = s.match(/(\d+(?:\.\d+)?)\s*[~～\-–]\s*\d+(?:\.\d+)?\s*년/);
  if (range) return Number(range[1]);
  const career = s.match(/경력\s*(\d+(?:\.\d+)?)\s*년/);
  if (career) return Number(career[1]);
  const en = s.match(/(\d+(?:\.\d+)?)\s*\+?\s*years?\s+of\s+experience/i);
  if (en) return Number(en[1]);
  return null;
}

export const SENIOR_TITLE_KEYWORDS = ['시니어', 'Senior', '리드', 'Lead', '팀장', 'Principal', 'Staff'];
export const SENIOR_MIN_YEARS = 5;
export const SKIP_TOLERANCE_YEARS = 0.5;

/** "2022.03 – 현재" 같은 기간 문자열을 [시작, 끝] 월 번호로. */
function parsePeriod(period: string, now: Date): [number, number] | null {
  const m = period.normalize('NFKC').match(/(\d{4})(?:[.\-/년\s]+(\d{1,2}))?\D*?[–~\-—]\s*(현재|재직\s*중|재직|now|present|(\d{4})(?:[.\-/년\s]+(\d{1,2}))?)/i);
  if (!m) return null;
  if ([m[2], m[5]].some((value) => value && (Number(value) < 1 || Number(value) > 12))) return null;
  const start = Number(m[1]) * 12 + (m[2] ? Number(m[2]) - 1 : 0);
  const current = now.getFullYear() * 12 + now.getMonth();
  const end = m[4] ? Math.min(current, Number(m[4]) * 12 + (m[5] ? Number(m[5]) - 1 : 11)) : current;
  return end >= start ? [start, end + 1] : null;
}

/** 경력 섹션 기간을 합쳐 근무한 달 수를 낸다. 인턴은 뺀다. 기간이 하나도 없으면 null. */
export function resumeMonths(resume: Resume, now = new Date()): number | null {
  const spans: [number, number][] = [];
  for (const s of resume.sections) {
    if (s.kind !== 'experience') continue;
    for (const e of s.entries) {
      if (/인턴|\bintern(?:ship)?\b/i.test(`${e.title} ${e.subtitle ?? ''}`)) continue;
      const p = e.period && parsePeriod(e.period, now);
      if (p) spans.push(p);
    }
  }
  if (!spans.length) return null;
  spans.sort((a, b) => a[0] - b[0]);
  let months = 0;
  let [cs, ce] = spans[0]!;
  for (const [s, e] of spans.slice(1)) {
    if (s <= ce) ce = Math.max(ce, e);
    else {
      months += ce - cs;
      [cs, ce] = [s, e];
    }
  }
  months += ce - cs;
  return months;
}

export function resumeYears(resume: Resume, now = new Date()): number | null {
  const months = resumeMonths(resume, now);
  return months === null ? null : Math.round((months / 12) * 10) / 10;
}

// ---- 점수 ----

export interface FitInput {
  title: string;
  experience: string | null;
  description: string;
}

export interface FitResult {
  score: number;
  matched: string[];
  missing: string[];
  requiredYears: number | null;
  resumeYears: number | null;
  /** 점수를 깎은 이유 등 */
  notes: string[];
}

export function scoreFit(job: FitInput, resume: Resume, now = new Date()): FitResult {
  const lines = postingLines(job.description);
  const jobText = [job.title, job.experience ?? '', ...lines.map(({ text }) => text)].join('\n');
  const jobSq = squash(jobText);
  const resText = resumeText(resume);
  const resSq = squash(resText);
  const matched: string[] = [];
  const missing: string[] = [];
  const terms = vocabulary(resume);
  for (const term of terms) {
    const has = matcher(term);
    if (!has(jobText, jobSq)) continue;
    (has(resText, resSq) ? matched : missing).push(term.name);
  }
  // 긴 용어가 짧은 용어를 품으면 짧은 쪽은 빼서 중복 계산을 막는다 (Spring Boot ⊃ Spring).
  const prune = (list: string[]) => list.filter((n) => !list.some((o) => o !== n && o.toLowerCase().startsWith(`${n.toLowerCase()} `)));
  const m = prune(matched);
  const mentioned = terms.filter((t) => matched.includes(t.name) || missing.includes(t.name));
  const alternatives = alternativeGroups(jobText, mentioned)
    .filter((group) => group.some((t) => matched.includes(t.name)))
    .flat();
  const x = prune(missing).filter((name) => {
    if (m.some((o) => o.toLowerCase().startsWith(`${name.toLowerCase()} `))) return false;
    const term = alternatives.find((t) => t.name === name);
    if (!term) return true;
    // 같은 기술이 다른 요건에서 별도로 요구되면 과소 평가하지 않는다.
    return jobText
      .split('\n')
      .some(
        (line) =>
          matchingTerms(line, [term]).length &&
          !alternativeGroups(line, mentioned).some((group) => group.includes(term) && group.some((t) => matched.includes(t.name))),
      );
  });
  const notes: string[] = [];
  const total = m.length + x.length;
  let score = total === 0 ? 50 : Math.round((m.length / total) * 100);
  if (total === 0) notes.push('공고에서 비교할 기술 용어를 찾지 못했습니다. 본문을 붙여 넣으면 더 정확해집니다.');
  else if (total < 3) score = Math.round(score * 0.8 + 10); // 용어가 너무 적으면 극단값을 누그러뜨린다

  const years = resumeYears(resume, now);
  const required = parseHardMinYears(
    [job.experience ?? '', job.title, ...lines.filter((line) => line.kind !== 'preferred').map(({ text }) => text)].join('\n'),
  );
  if (years !== null && required !== null && required > years + SKIP_TOLERANCE_YEARS) {
    score = Math.round(score * 0.5);
    notes.push(`요구 경력 ${required}년 이상, 내 경력 약 ${years}년이라 점수를 낮췄습니다.`);
  }
  if (years !== null && years < SENIOR_MIN_YEARS && SENIOR_TITLE_KEYWORDS.some((k) => job.title.toLowerCase().includes(k.toLowerCase()))) {
    score = Math.round(score * 0.7);
    notes.push('시니어·리드 포지션이라 점수를 낮췄습니다.');
  }
  return { score: Math.max(0, Math.min(100, score)), matched: m, missing: x, requiredYears: required, resumeYears: years, notes };
}
