import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CareerGraph } from '../../shared/career.js';
import { sampleResume } from '../../shared/sample.js';
import { recommendCareer } from './career.js';
import { matchingTerms, BASE_TERMS, scoreFit } from './fit.js';
import { postingLines } from './posting.js';
import { reviewRequirements } from './requirements.js';

const now = new Date('2026-10-01');
const record = { id: 'one', title: '기본 이력서', documentType: '이력서', data: sampleResume, updatedAt: now.toISOString() };
const job = { title: '플랫폼 엔지니어', experience: null, description: '기본 요건' };
const graph: CareerGraph = {
  categories: [],
  links: [],
  items: [
    {
      id: 'one',
      kind: 'projects',
      categoryName: '프로젝트',
      categoryId: 'projects',
      name: '배포 자동화',
      detail: 'Kubernetes로 서비스 배포',
      comment: '비공개',
      originalDetail: '원본',
    },
  ],
};

test('안내 문구와 단어 경계로 만들어진 인사 키워드는 점수와 추천을 바꾸지 않는다', () => {
  const source = { ...job, description: 'Kotlin, AWS, Redis 운영' };
  const baseline = scoreFit(source, sampleResume, now);
  const noisy = { ...job, description: `${source.description}. 장애를 줄인 사례와 공식 채용 페이지 안내.\n채용 절차\n인사팀과 Kubernetes 면접` };
  const fit = scoreFit(noisy, sampleResume, now);
  assert.equal(fit.score, 100);
  assert.deepEqual(fit, baseline);
  assert.deepEqual(recommendCareer(noisy, graph), []);
  assert.deepEqual(
    matchingTerms('인사 관리와 채용 프로세스 운영', BASE_TERMS).map((t) => t.name),
    ['운영', '인사', '채용'],
  );
  assert.deepEqual(matchingTerms('줄인 사례, 채용 안내, 채용 절차, 인사이트, 개인사업자', BASE_TERMS), []);
});

test('마크다운과 한영 제목을 분류하고 우대 연차는 필수 연차에 넣지 않는다', () => {
  const description = '## 주요 업무\n- 채용 프로세스 운영\n[필수] 인사 관리\nPreferred qualifications:\n* 경력 10년 이상\n복지 및 혜택\n교육비 지원';
  assert.deepEqual(postingLines(description), [
    { kind: 'responsibility', text: '채용 프로세스 운영' },
    { kind: 'required', text: '인사 관리' },
    { kind: 'preferred', text: '경력 10년 이상' },
  ]);
  assert.equal(scoreFit({ ...job, description }, sampleResume, now).requiredYears, null);
});

test('공고의 각 요건에 실제 이력서 문장과 경력 기록을 연결하고 단순 운영과 연차는 과대 판정하지 않는다', async () => {
  const review = await reviewRequirements(
    { ...job, description: '자격 요건: Kotlin 경험\n- Kubernetes 운영\n- 운영 경험\n- Kotlin과 Terraform\n- Kotlin 경력 3년 이상\n- 경력 3년 이상' },
    record,
    graph,
    now,
  );
  assert.equal(review.source, 'local');
  assert.deepEqual(
    review.requirements.map((r) => r.status),
    ['resume', 'career', 'review', 'review', 'review', 'resume'],
  );
  assert.match(review.requirements[0].evidence[0].excerpt, /Spring Boot \+ Kotlin/);
  assert.equal(review.requirements[1].evidence[0].excerpt, graph.items[0].detail);
  assert.deepEqual(review.requirements[3].missing, ['Terraform']);
  assert.doesNotMatch(JSON.stringify(review), /비공개|원본/);
  const empty = await reviewRequirements({ ...job, description: 'Kubernetes' }, null, graph, now);
  assert.equal(empty.requirements[0].status, 'career');
});

test('AI에는 공고 행만 전달하고 없는 행 또는 잘못된 응답은 기본 결과로 대체한다', async () => {
  let prompt = '';
  let text = '{"requirements":[{"index":0,"kind":"responsibility","text":"새로운 요구 사항"}]}';
  const ai = {
    complete: async (input: { prompt: string }) => {
      prompt = input.prompt;
      return { text, providerId: 'fake', model: null };
    },
  };
  const analysis = { ai, signal: new AbortController().signal };
  const source = { ...job, description: 'Kotlin 개발\n필수 요건: Redis 운영\n연락처 hiring@example.com 010-0000-0000 https://example.com/test' };
  const review = await reviewRequirements(source, record, graph, now, analysis);
  assert.equal(review.source, 'ai');
  assert.equal(review.requirements[0].text, 'Kotlin 개발');
  assert.equal(review.requirements[0].kind, 'responsibility');
  assert.equal(review.requirements[1].kind, 'required');
  assert.match(prompt, /Kotlin 개발/);
  assert.doesNotMatch(prompt, /배포 자동화|Kubernetes|비공개|페이노트|김예시|기본 이력서|@|010-|example.com/);
  text = '{"requirements":[{"index":9,"kind":"preferred"}]}';
  const fallback = await reviewRequirements(source, record, graph, now, analysis);
  assert.equal(fallback.source, 'fallback');
  assert.equal(fallback.requirements[0].kind, 'other');
});

test('팀 소개와 지원 안내 사이에 나오는 업무, 필수, 우대 문장만 대조한다', async () => {
  const description = [
    '합류하게 될 팀에 대해 알려드려요',
    '팀은 사용자 인터뷰를 담당합니다.',
    '합류하면 함께 할 업무예요',
    '1. 쿠버네티스 기반 배포 자동화',
    '이런 분과 함께하고 싶어요',
    '• AWS 또는 GCP 경험이 있는 분',
    '이런 분이라면 더 좋아요',
    '• 테라폼을 8년 이상 사용한 분',
    '이력서는 이렇게 작성하시는 걸 추천해요',
    'Java 개발 성과가 있다면 알려주세요.',
    '회사로의 합류 여정',
    '인사팀과의 면접, 채용 안내',
  ].join('\n');
  const review = await reviewRequirements({ ...job, description }, record, graph, now);
  assert.deepEqual(
    review.requirements.map(({ kind, status }) => [kind, status]),
    [
      ['responsibility', 'career'],
      ['required', 'resume'],
      ['preferred', 'review'],
    ],
  );
  const fit = scoreFit({ ...job, description }, sampleResume, now);
  assert.deepEqual(fit.matched, ['AWS']);
  assert.deepEqual(fit.missing, ['Kubernetes', 'Terraform']);
  assert.equal(fit.requiredYears, null);
});

test('기술 선택지와 동시 요구를 구분하고 다른 문장에 있는 별도 필수 요건을 남긴다', async () => {
  const description = '필수: AWS, GCP, Azure 중 하나 이상 사용\nAWS 및 Azure 연동\nAWS 또는 GCP와 Helm을 사용한 배포';
  const { requirements } = await reviewRequirements({ ...job, description }, record, graph, now);
  assert.deepEqual(
    requirements.map((row) => row.missing),
    [[], ['Azure'], ['Helm']],
  );
  assert.deepEqual(scoreFit({ ...job, description }, sampleResume, now).missing, ['Azure', 'Helm']);
});

test('문서에 표시되는 프로젝트 관계에서 기술 근거를 찾는다', async () => {
  const enriched = structuredClone(record);
  enriched.data.sections[1].entries[0].connections = [{ from: '배포 자동화', label: '사용 기술', to: 'Helm' }];
  const description = '자격 요건: Helm 경험';
  const { requirements } = await reviewRequirements({ ...job, description }, enriched, graph, now);
  assert.equal(requirements[0].status, 'resume');
  assert.match(requirements[0].evidence[0].excerpt, /사용 기술 → Helm/);
  assert.deepEqual(scoreFit({ ...job, description }, enriched.data, now).matched, ['Helm']);
});

test('AWS 사용 경험만으로 자격증 보유를 판단하지 않는다', async () => {
  const description = '필수: AWS 자격증 보유\n우대: AWS Certified Solutions Architect';
  const initial = await reviewRequirements({ ...job, description }, record, graph, now);
  assert.deepEqual(
    initial.requirements.map((r) => r.status),
    ['review', 'review'],
  );
  const updated = structuredClone(graph);
  updated.items.push({
    kind: 'certifications',
    id: 'two',
    name: 'AWS Certified Solutions Architect',
    categoryId: 'certifications',
    categoryName: '자격증',
    detail: '취득',
    comment: '',
  });
  updated.items[1].detail = '취득 예정';
  const pending = await reviewRequirements({ ...job, description }, record, updated, now);
  assert.deepEqual(
    pending.requirements.map((r) => r.status),
    ['review', 'review'],
  );
  updated.items[1].detail = '취득';
  const result = await reviewRequirements({ ...job, description }, record, updated, now);
  assert.deepEqual(
    result.requirements.map((r) => r.status),
    ['career', 'career'],
  );
});

test('공고에 덧붙인 검토 메모에서 필수 기술과 연차를 추출하지 않는다', () => {
  for (const label of ['지원 검토 메모', '### 지원 메모 (개인용)', '[공고 검토 노트]']) {
    const description = `주요 업무\n메모 서비스 개발\n${label}\n\n필수 요건\nKubernetes 경력 10년 이상`;
    assert.deepEqual(postingLines(description), [{ kind: 'responsibility', text: '메모 서비스 개발' }]);
    assert.equal(scoreFit({ ...job, description }, sampleResume, now).requiredYears, null);
  }
});

test('지원할 때 낼 링크와 고용 형태를 직무 요건에서 빼고 실제 채용 업무와 기술 요건은 남긴다', () => {
  const lines = postingLines(
    '지원 요건\n정규직 채용 업무 경험\n계약직으로 시작하는 정규직 채용입니다. 지원 시 포트폴리오 또는 Git 링크가 필요합니다. Git 사용 경험 필수',
  );
  assert.deepEqual(
    lines.map((l) => l.text),
    ['정규직 채용 업무 경험', 'Git 사용 경험 필수'],
  );
});

test('구체적인 도구를 사용한 기록을 상위 기술의 근거로 인용하며 역방향으로 추측하지 않는다', async () => {
  const text = 'Terraform으로 EKS 클러스터를 구축했습니다.';
  const source = { ...graph, items: [{ ...graph.items[0], detail: text }] };
  const review = await reviewRequirements({ ...job, description: '필수 요건\nKubernetes와 IaC 운영\nKubernetes 자격증' }, null, source, now);
  assert.equal(review.requirements[0].status, 'career');
  assert.equal(review.requirements[0].evidence[0].excerpt, text);
  assert.equal(review.requirements[1].status, 'review');
  const specific = await reviewRequirements({ ...job, description: '필수 요건\nEKS 운영' }, null, graph, now);
  assert.deepEqual(specific.requirements[0].missing, ['EKS']);
});
