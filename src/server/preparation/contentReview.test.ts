import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Resume } from '../../shared/resume.js';
import { reviewContent } from './contentReview.js';

function project(...lines: string[]) {
  const data: Resume = {
    version: 1,
    basics: { name: '가상 인물', links: [] },
    sections: [
      {
        kind: 'projects',
        id: 'projects',
        title: '프로젝트',
        entries: [{ id: 'example', title: '주문 내역 조회', bullets: lines.map((text, i) => ({ id: `line-${i}`, text })) }],
      },
    ],
  };
  return { data, documentType: '이력서' };
}
const job = { description: '필수요건\n- Kubernetes 운영 경험\n- Redis 사용 경험\n우대사항\n- Python 개발 경험', title: '서버 개발', experience: null };
const action = '주문 내역을 조회하는 API에 캐시를 적용했습니다.';
const effect = '조회 시간이 평균 3초에서 1초로 줄었습니다.';
const codes = (lines: string[]) => reviewContent(project(...lines)).findings.map((f) => f.code);

test('채용담당자에게는 추상적인 제목과 반복한 사례를 구분하고 이전 문장의 위치를 제공한다', () => {
  const doc = project(action, effect);
  doc.data.sections[0].entries[0].title = '주요 프로젝트';
  doc.data.sections[0].entries.push({ id: 'another', title: '주문 통계', bullets: [{ id: 'other', text: action.replace('주문 내역', '주문내역') }] });
  const before = structuredClone(doc);
  const { findings } = reviewContent(doc);
  const heading = findings.find((f) => f.code === 'generic-title')!;
  assert.equal(heading.entryId, 'example');
  assert.equal(heading.itemId, undefined);
  assert.equal(heading.perspective, 'recruiter');
  const same = findings.find((f) => f.code === 'duplicate')!;
  assert.equal(same.itemId, 'other');
  assert.match(same.location, /2번 항목/);
  assert.match(same.reason, /1번 항목/);
  assert.ok(findings.every((f) => f.location.trim() && f.reason.trim() && f.suggestion.trim()));
  assert.deepEqual(doc, before);
});

test('필수요건은 적용 사례가 있는지 대조하고 별칭과 선택 조건을 인정한다', () => {
  const doc = project('K8s 환경에서 주문 서비스를 배포했습니다.', effect);
  doc.data.sections.push({ kind: 'skills', id: 'tools', title: '기술', entries: [{ id: 'db', title: 'Redis', bullets: [] }] });
  const review = reviewContent(doc, job);
  assert.equal(review.requiredCount, 2);
  assert.deepEqual(
    review.findings.map((f) => f.code),
    ['listed-only'],
  );
  assert.match(review.findings[0].reason, /Redis/);
  assert.doesNotMatch(JSON.stringify(review), /Python/);
  doc.data.sections.pop();
  assert.deepEqual(
    reviewContent(doc, job).findings.map((f) => f.code),
    ['requirement'],
  );
  const choice = reviewContent(doc, { ...job, description: '자격요건\nKubernetes 또는 Docker 중 하나의 운영 경험' });
  assert.deepEqual(choice.findings, []);
  const essay = reviewContent({ ...doc, documentType: '자기소개서' }, job);
  assert.equal(essay.requiredCount, 0);
});

test('현업 검토는 같은 프로젝트의 여러 문장을 모아 구현과 검증 결과를 따로 찾는다', () => {
  assert.deepEqual(codes([action]), ['missing-effect']);
  assert.deepEqual(codes([effect]), ['missing-action']);
  assert.deepEqual(codes([action, effect]), []);
  assert.deepEqual(codes([action, '담당자가 직접 내역을 확인할 수 있게 됐습니다.']), []);
  assert.deepEqual(codes(['정산 프로젝트에 참여했습니다.']), ['role-only']);
  assert.deepEqual(codes([action, '조회 속도가 크게 향상됐습니다.']), ['vague-effect']);
});

test('문체 검토는 기술 목록과 업무 문장을 구분하고 내부 메모를 인용하지 않는다', () => {
  const doc = project('조회, 설계, 구현, 검증', '변경 사항을 적용했습니다. 이력을 확인했다.', '관리 메모: 비공개 자료', '주문 서비스 개발 운영 관리 구축');
  const { findings } = reviewContent(doc);
  assert.deepEqual(
    findings.filter((f) => f.perspective === 'language').map((f) => f.code),
    ['noun-list', 'mixed-ending', 'memo', 'noun-chain'],
  );
  assert.doesNotMatch(JSON.stringify(findings), /비공개 자료/);
  assert.equal(findings.find((f) => f.code === 'memo')!.itemId, 'line-2');
  assert.deepEqual(codes(['메모리 사용량을 분석하고 데이터 출처를 검증했습니다.', effect, '사용 기술: 주문 처리, 설계, 구현']), []);
  for (const kind of ['education', 'certifications', 'skills'] as const) {
    const item = project('시험, 제출, 심사');
    item.data.sections[0].kind = kind;
    assert.deepEqual(reviewContent(item).findings, []);
  }
});

test('첨부 PDF는 편집본을 근거로 섞지 않고 추출한 실제 쪽과 행을 표시한다', () => {
  const doc = project('Redis로 주문 데이터를 처리했습니다.', effect);
  const pdf = { origin: 'submission' as const, text: ['문서 첫 쪽', '가상 서비스\n주문, 조회, 검증, 운영\n내부 메모: 미완성'] };
  const review = reviewContent(doc, job, pdf);
  assert.equal(review.source, 'submission');
  const notice = review.findings.find((f) => f.code === 'noun-list')!;
  assert.equal(notice.page, 2);
  assert.match(notice.location, /2행/);
  assert.equal(notice.itemId, undefined);
  assert.ok(review.findings.some((f) => f.code === 'requirement' && f.reason.includes('Redis')));
  assert.doesNotMatch(JSON.stringify(review), /미완성|주문 데이터를 처리/);
  const edited = reviewContent(project(action), undefined, { origin: 'editor', text: ['첫 쪽', action.replace(/ /g, '\n')] });
  assert.equal(edited.findings[0].page, 2);
  assert.equal(edited.findings[0].itemId, 'line-0');
  assert.deepEqual(reviewContent(project(action), job, { origin: 'submission', text: [''] }).findings, []);
});

test('자격증을 발급받은 사실과 현업에서 사용한 근거를 구분한다', () => {
  const doc = project(action, effect);
  doc.data.sections.push({ kind: 'certifications', id: 'certifications', title: '자격증', entries: [{ id: 'cert', title: 'AWS Certified', bullets: [] }] });
  const review = reviewContent(doc, { ...job, description: '필수요건\nAWS 자격증\nAWS 운영 경험' });
  assert.deepEqual(
    review.findings.map((f) => f.code),
    ['listed-only'],
  );
});

const minimum = { ...job, experience: '경력 5년 이상', description: '' };
function employment(period?: string) {
  const data: Resume = {
    version: 1,
    basics: { name: '가상 인물', links: [] },
    sections: [
      {
        id: 'jobs',
        title: '경력',
        kind: 'experience',
        entries: [{ id: 'one', title: '가상 회사', period, bullets: [] }],
      },
    ],
  };
  return { data, documentType: '간략 이력서' };
}

test('회사명과 근무 기간만 있는 이력서에서도 공고의 최소 경력과 대조하고 누락 확인을 권한다', () => {
  const doc = employment('2023.01~2024.01');
  const result = reviewContent(doc, minimum);
  assert.equal(result.requiredCount, 1);
  assert.equal(result.findings.length, 1);
  const [finding] = result.findings;
  assert.equal(finding.code, 'period');
  assert.match(finding.reason, /5년 이상.*약 1\.1년/);
  assert.match(finding.suggestion, /빠진 경력/);
  const requirements = reviewContent(doc, { ...job, description: '필수요건\n경력 5년 이상\nRedis 운영 경험' });
  assert.equal(requirements.requiredCount, 2);
  assert.deepEqual(
    requirements.findings.map((f) => f.code),
    ['period', 'requirement'],
  );
  doc.data.sections[0].entries[0].bullets.push({ id: 'task', text: '주문 내역 검증' });
  assert.equal(reviewContent(doc, { ...job, description: '경력 5년 이상' }).findings[0].code, 'period');
});

test('기간이 없거나 중복된 경우와 기준을 채운 경우를 구분하고 경력 부족을 단정하지 않는다', () => {
  assert.match(reviewContent(employment(), minimum).findings[0].reason, /확인하기 어렵습니다/);
  assert.deepEqual(reviewContent(employment('2020.01 – 2024.12'), minimum).findings, []);
  const overlap = employment('2020.01~2022.12');
  overlap.data.sections[0].entries.push({ id: 'two', title: '가상 기업', period: '2021.01~2023.12', bullets: [] });
  const review = reviewContent(overlap, { ...minimum, description: '필수요건\n경력 5년 이상' });
  assert.equal(review.findings.length, 1);
  assert.match(review.findings[0].reason, /약 4년/);
  assert.doesNotMatch(review.findings[0].reason, /미달|탈락/);
});

test('우대 연차와 별도 PDF 및 부속 서류에 이력서 근무 기간 경고를 붙이지 않는다', () => {
  const doc = employment('2023.01~2024.01');
  doc.data.sections[0].entries[0].bullets.push({ id: 'task', text: '주문 내역 검증' });
  for (const documentType of ['경력기술서', '포트폴리오', '자기소개서', 'Cover Letter']) {
    assert.deepEqual(reviewContent({ ...doc, documentType }, minimum).findings, []);
  }
  assert.deepEqual(reviewContent(doc, minimum, { origin: 'submission', text: ['별도로 작성한 제출 서류'] }).findings, []);
  assert.equal(reviewContent(doc, minimum, { origin: 'editor', text: ['가상 회사'] }).findings[0].code, 'period');
  assert.deepEqual(reviewContent(doc, { ...job, description: '우대사항\n경력 5년 이상', experience: '경력 5년 이상 우대' }).findings, []);
});

test('사용자가 할 수 있게 된 일과 출시·활용·시간 단축도 작업의 결과로 인정한다', () => {
  for (const outcome of [
    '다른 부서에서도 주문 조회 기능을 사용할 수 있습니다.',
    '다른 지점에서도 같은 화면을 쓸 수 있게 됐습니다.',
    '담당자가 직접 주문 목록을 출력할 수 있도록 했습니다.',
    '주문 관리 앱 새 버전 출시',
    '운영자가 직접 배송지를 수정하도록 변경했습니다.',
    '현재 세 곳의 지점에서 사용 중입니다.',
    '주문 조회 시간이 짧아졌습니다.',
  ])
    assert.deepEqual(codes([action, outcome]), [], outcome);
  assert.deepEqual(codes([action, '관리 앱 새 버전 출시 예정']), ['missing-effect']);
});

function report(documentType: string) {
  const doc = project();
  doc.documentType = documentType;
  const section = doc.data.sections[0];
  section.title = '주문 내역 조회 화면';
  section.entries = [
    { id: 'design', title: '설계', bullets: [{ id: 'plan', text: '매장별 조회 권한을 설계했습니다.' }] },
    { id: 'implementation', title: '구현', bullets: [{ id: 'work', text: action }] },
    { id: 'effect', title: '결과', bullets: [{ id: 'use', text: effect }] },
  ];
  return doc;
}

test('경력기술서와 포트폴리오에서는 한 프로젝트의 소제목을 묶어 판단하고 다른 섹션의 결과를 가져오지 않는다', () => {
  for (const type of ['경력기술서', '포트폴리오']) {
    const doc = report(type);
    assert.deepEqual(reviewContent(doc).findings, []);
    doc.data.sections[0].entries.pop();
    const other = project(effect).data.sections[0];
    other.id = 'unrelated';
    doc.data.sections.push(other);
    const findings = reviewContent(doc).findings;
    assert.deepEqual(
      findings.map((f) => f.code),
      ['missing-effect', 'missing-action'],
    );
    assert.equal(findings[0].itemId, 'plan');
    assert.equal(findings[1].itemId, 'line-0');
    doc.data.sections[0].entries[1].bullets.push({ id: 'todo', text: '검토 메모: 수정 필요' });
    assert.ok(reviewContent(doc).findings.some((f) => f.code === 'memo' && f.itemId === 'todo'));
  }
});

test('서로 다른 프로젝트는 개별 검토하고 경력 요약에는 매번 결과를 요구하지 않는다', () => {
  const doc = report('경력기술서');
  const section = doc.data.sections[0];
  section.title = '주요 프로젝트';
  section.entries[0].title = '조회 권한 관리';
  section.entries[1].title = '주문 조회 화면';
  section.entries[2].title = '조회 성능 개선';
  assert.equal(reviewContent(doc).findings.filter((f) => f.code === 'missing-effect').length, 2);
  const summary = employment('2020.01~2024.12');
  summary.data.sections[0].entries[0].text = {
    id: 'detail',
    text: '온라인 주문 서비스를 운영하면서 매장별 재고와 주문 내역을 관리하고 배포 이력을 검토하는 업무를 담당했습니다.',
  };
  assert.deepEqual(reviewContent(summary).findings, []);
});

test('제출 파일의 기술 표와 쪽번호는 문장 나열에서 제외하고 필수 기술의 언급은 남긴다', () => {
  const report = reviewContent(project(action), job, {
    origin: 'submission',
    text: ['주요 기술\n개발 도구 Java, Python, Redis, Git\n가상 인물 / 개발자 지원서 1 / 2', '주문, 결제, 배송\n가상 인물 / 개발자 지원서 2 / 2'],
  });
  assert.ok(report.findings.some((f) => f.code === 'listed-only' && f.reason.includes('Redis')));
  assert.deepEqual(
    report.findings.filter((f) => f.code === 'noun-list').map((f) => f.excerpt),
    ['주문, 결제, 배송'],
  );
});

test('제출 PDF에서 상위 기술은 구체적인 작업으로 확인하고 도구 나열과 예정된 작업을 구분한다', () => {
  const role = { ...job, description: '필수요건\nIaC\nKubernetes\nCI/CD' };
  const check = (body: string) =>
    reviewContent(project(action), role, { origin: 'submission', text: [body] }).findings.filter((f) => f.perspective === 'recruiter');
  assert.deepEqual(check('Terraform 모듈을 구현했습니다.\nEKS 클러스터를 운영했습니다.\nGitLab CI와 Argo CD로 배포 자동화'), []);
  assert.equal(check('기술: Terraform, EKS, Argo CD').length, 3);
  assert.equal(check('Terraform으로 EKS를 구축할 예정입니다.\nArgo CD를 연동했습니다.').length, 3);
  assert.equal(check('EKS를 운영했습니다.\nTerraform 모듈을 개발했습니다.\nGitLab CI로 빌드 자동화').length, 1);
});
