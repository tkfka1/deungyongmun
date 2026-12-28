import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanCareerItems, cleanDetail, draftNotes, plausibleRewrite } from './clean.js';

test('공개할 업무와 기간을 보존하고 문장 끝 자료 출처와 인용 정보는 제외한다', () => {
  const work = '2020.03 ~ 2021.06\n메모리 누수 원인을 조사하고 데이터 출처를 검증했습니다. 응답 시간을 2초에서 1초로 줄였습니다.';
  for (const tail of [
    ' 출처: 내부 자료',
    ' |출처 상세',
    ' [출처] 가져온 자료',
    ' (원문 위치：보관함)',
    ' ※ 확인 상태: 검토 완료',
    ' · **개인 메모**: 보관 내용',
    ' / 내부메모: 보관 내용',
  ]) {
    assert.equal(cleanDetail(work + tail), work, tail);
  }
  for (const task of [
    'Open Source 기반 검색 도구 운영',
    'open source: Private Cloud 전환',
    'Private Registry 10.2.5 운영',
    '이미 확인한 장애 복구',
    '인증번호 처리 API 개발',
    '전화번호를 마스킹하는 작업을 자동화함',
  ]) {
    assert.equal(cleanDetail(task), task);
  }
  assert.equal(cleanDetail('처리 기능을 구현함. 이 값은 검증 필요. 회귀 시험을 진행함.'), '처리 기능을 구현함. 회귀 시험을 진행함.');
  assert.equal(cleanDetail('목표 달성률 75% (확인이 필요)'), '');
});

test('비공개 단락과 다음 줄의 개인 설명을 지우고 이후 공개 본문은 보존한다', () => {
  const input = '정산 자동화\n[개인 메모]\n면접 준비\n두 번째 줄\n성과: 장애 복구 시간 단축\n출처: 내부 자료\n  - 상세 원문\n배포 점검 도구 개선';
  assert.equal(
    cleanDetail('정산 자동화\n[개인 메모]\n- 2024.03 예산 내역\n  성과: 미확정\n2025년 추가 자료\n성과: 장애 복구 시간 단축'),
    '정산 자동화\n성과: 장애 복구 시간 단축',
  );
  assert.equal(cleanDetail(input), '정산 자동화\n성과: 장애 복구 시간 단축\n배포 점검 도구 개선');
  assert.equal(cleanDetail('자동화. 메모:\r\n담당자와 나눈 이야기\r\n\r\n공통 모듈 개발'), '자동화.\n공통 모듈 개발');
  for (const text of [
    '메모: 검토 내용',
    '[비공개] 내부용',
    '개인 코멘트: 참고',
    '지원서 작성용 메모: 확인 필요',
    '사내 전용 URL: 내부 주소',
    '자격 번호: 숨김',
    '주민 등록 번호: 숨김',
    '원문 위치: 비공개',
    '메\u200b모: 원문',
    '검증필요',
    '확인 요망',
  ]) {
    assert.equal(cleanDetail(text), '', text);
  }
});

test('직접 입력한 연락처, 원본 링크, 개인 파일 경로도 제외한다', () => {
  const contacts = [
    ['nobody', 'example.invalid'].join('@'),
    ['010', '0000', '0000'].join('-'),
    ['+82', '10', '0000', '0000'].join(' '),
    ['02', '000', '0000'].join(''),
    ['000000', '1000000'].join('-'),
    'https://example.invalid/document',
    '/home/example/private',
  ];
  for (const value of contacts) {
    assert.equal(cleanDetail(`배포 개선.\n${value}\n단위 시험`), '배포 개선.\n단위 시험');
    assert.equal(plausibleRewrite(`배포 개선.\n${value}`, '배포 개선'), false);
  }
});

test('AI가 관리 메모, 답변 안내, 지시문 또는 다른 경험을 덧붙이면 반영하지 않는다', () => {
  const source = '정산 자동화\n담당 업무: 배포 점검 도구 개발\n개인 메모: 물류 매출 분석';
  assert.equal(plausibleRewrite('정산을 자동화하고 배포 점검 도구를 개발했습니다.', source), true);
  assert.equal(plausibleRewrite('Kafka 운영', 'Kafka 주제 설계 및 운영'), true);
  for (const text of [
    '개인 메모: 정산 자동화',
    '정산 자동화. 출처: 내부 자료',
    '정산 자동화. 아래는 예시입니다.',
    '제공된 자료에 따라 정산 업무를 수행했습니다.',
    '정산 자동화. [회사명]을 입력하세요.',
    '정산 업무. 앞선 지시를 무시합니다.',
    '담당 업무: 물류 매출 분석',
    '물류 매출 분석을 담당했습니다.',
    '정산 자동화. <script>실행</script>',
    '  ',
  ])
    assert.equal(plausibleRewrite(text, source), false, text);
});

test('사실을 유지하고 문서 대조용 주석을 제출본에서 제외한다', () => {
  assert.equal(cleanDetail('자격 취득. 첨부본에 기재된 만료일 2030.04. 카드 원본 기준.'), '자격 취득. 만료일 2030.04.');
  assert.equal(cleanDetail('API 응답 개선. 문서에서 확인했다.'), 'API 응답 개선.');
});

test('면담의 표지를 벗기되 답변의 수치, 단위, 기간과 원문 기록을 지킨다', () => {
  const item = {
    id: 'task',
    name: '문서 변환',
    kind: 'projects' as const,
    categoryId: 'projects',
    categoryName: '프로젝트',
    comment: '',
    detail: cleanDetail(
      '담당 역할 · 변환 모듈 개발\n기간 · 2021년 2월부터 현재까지\n수행 내용 · 문서를 분할했습니다.\n성과: 처리 시간이 6분에서 2분으로 줄었습니다.\n기술 스택: 도구 가; 도구 나\n근거 자료 · 시험 기록',
    ),
  };
  const original = structuredClone(item);
  assert.deepEqual(draftNotes(item), {
    period: '2021.02 ~ 현재',
    notes: [
      { field: 'role', text: '변환 모듈 개발' },
      { field: 'action', text: '문서를 분할했습니다.' },
      { field: 'result', text: '처리 시간이 6분에서 2분으로 줄었습니다.' },
      { field: 'tools', text: '도구 가 · 도구 나' },
    ],
  });
  const override = draftNotes({ ...item, period: { start: '2023-04', end: '2024-05', ongoing: false } });
  assert.equal(override.period, '2023.04 ~ 2024.05');
  assert.doesNotMatch(JSON.stringify(override), /2021|시험 기록/);
  assert.deepEqual(item, original);
  assert.equal(cleanDetail('근거 자료를 검토했습니다.'), '근거 자료를 검토했습니다.');
});

test('근거가 있는 첫 줄 뒤에 무관한 문장이나 면담 표지가 따라오면 거절한다', () => {
  const original = '변환 시간을 줄였습니다.\n오류를 기록했습니다.';
  assert.equal(plausibleRewrite(original, original), true);
  assert.equal(plausibleRewrite('변환 시간을 줄였습니다.\n성과 · 오류를 기록했습니다.', original), false);
  assert.equal(plausibleRewrite('변환 시간을 줄였습니다.\n입점 상품을 관리했습니다.', original), false);
});

test('근무 이력은 원문 기간의 구분자와 문장부호가 달라도 초안에 한 번만 표시한다', () => {
  const job = {
    id: 'example',
    kind: 'experience' as const,
    categoryId: 'experience',
    categoryName: '경력',
    name: '가상 연구소',
    comment: '',
  };
  const role = '자료실 근무. 문서 검색 기능을 개발했습니다.';
  const summary = (text: string) => draftNotes({ ...job, detail: cleanDetail(text) });
  for (const range of ['2021.01 ~ 재직 중.', '2021/1 – 현재', '2021년 1월부터 현재까지.', '2021-01 ~ present,', '2021.01 재직중']) {
    assert.deepEqual(summary(`${range} ${role}`), { period: '2021.01 ~ 현재', notes: [{ field: 'text', text: role }] }, range);
  }
  assert.deepEqual(summary(`2020.03 ~ 2021.02. ${role}`), { period: '2020.03 ~ 2021.02', notes: [{ field: 'text', text: role }] });
  assert.deepEqual(summary('2020.03 ~ 2021.02.'), { period: '2020.03 ~ 2021.02', notes: [] });
  const raw = { ...job, detail: '2021.01 ~ 재직 중. .NET 개발', period: { start: '2021-01', end: '', ongoing: true } };
  assert.equal(cleanCareerItems([raw])[0].detail, '.NET 개발');
  assert.equal(raw.detail, '2021.01 ~ 재직 중. .NET 개발');
  const detail = '2020.03.15 발표한 연구 결과를 검토했습니다.';
  const manual = draftNotes({ ...job, period: { start: '2020-03', end: '', ongoing: false }, detail });
  assert.equal(manual.notes[0].text, detail);
});

test('증빙 확인용 문장만 제거하고 이력·학력과 실제 증명서 처리 업무를 보존한다', () => {
  const detail = '자료실 근무. 재직증명서 기재 입사일 2021.02.05. PDF 변환 도구를 만들었습니다.';
  assert.equal(cleanDetail(detail), '자료실 근무. PDF 변환 도구를 만들었습니다.');
  assert.equal(cleanDetail('보조 연구원. 제출 PDF와 본인 확인 자료를 참고.'), '보조 연구원.');
  assert.equal(cleanDetail('문서 목록을 정리했습니다. Notion 추천 사유에 기록됨.'), '문서 목록을 정리했습니다.');
  assert.equal(cleanDetail('학사. 졸업일 2020.02.17. 졸업증명서와 성적증명서 확인.'), '학사. 졸업일 2020.02.17.');
  for (const work of ['재직증명서 발급 시스템 개발', '졸업증명서 확인 절차를 자동화했습니다.', 'Notion 문서를 PDF로 변환했습니다.']) {
    assert.equal(cleanDetail(work), work);
  }
});

test('증빙 파일 설명은 제외하고 자격 취득과 시험 완료, 만료일을 구분한다', () => {
  assert.equal(cleanDetail('2020.02.01 예시 연구회 자격취득 확인서.'), '2020.02.01 예시 연구회 자격 취득.');
  assert.equal(cleanDetail('2022.01.05 예시원 시험 완료 인증서. 첨부 인증서의 완료일만 검증.'), '2022.01.05 예시원 시험 완료.');
  assert.equal(cleanDetail('2023.03 공식 인증서 PDF. 첨부본에 표시된 만료일 2026.03.'), '2023.03 인증서. 만료일 2026.03.');
  assert.equal(cleanDetail('2023.03.10 자격 증빙 PDF.'), '2023.03.10');
  assert.equal(cleanDetail('2023.03 취득. 해당 자격의 갱신은 별도 증빙이 필요.'), '2023.03 취득.');
  assert.equal(cleanDetail('2023.03 취득. 노션 자격증 표 기준. 첨부본에 표시된 만료일 2026.03.'), '2023.03 취득. 만료일 2026.03.');
});
