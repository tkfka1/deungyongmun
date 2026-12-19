import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanDetail, plausibleRewrite } from './clean.js';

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
