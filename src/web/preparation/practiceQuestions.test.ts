import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coaching, practiceQuestions } from './practiceQuestions.js';

test('제출 PDF에서 지원 분야와 관련된 문장을 우선하고 쪽수와 실제 문장을 유지한다', () => {
  const pages = [
    '보고서 작성 과정 자동화로 마감 시간 30% 단축\n영업 부서와 협업하여 분기별 목표를 조율',
    '플랫폼 장애 원인을 분석하고 배포 절차를 변경\n플랫폼 장애 원인을 분석하고 배포 절차를 변경\n결제 시스템 전환을 검토하고 설계',
    '서비스 운영 교육을 기획하고 직접 진행',
  ];
  const items = practiceQuestions(pages, '플랫폼 운영');
  assert.equal(items[0].page, 2);
  assert.equal(items[0].angle, 'recovery');
  assert.equal(items.length, 5);
  assert.equal(new Set(items.map((q) => q.question)).size, items.length);
  assert.equal(new Set(items.map((q) => q.text)).size, items.length);
  for (const item of items) assert.ok(pages[item.page - 1].includes(item.text));
});

test('연락처가 있는 문장과 빈 페이지를 제외하며 적은 경력만 있어도 다른 관점으로 질문한다', () => {
  const pages = ['', '이메일 user@example.test 프로젝트 관리\n연락처 개발팀 운영 담당\nhttps://example.invalid 설계 프로젝트'];
  assert.deepEqual(practiceQuestions(pages, ''), []);
  const sentence = '프로젝트 관리 도구를 전환';
  const items = practiceQuestions([...pages, sentence], '');
  assert.equal(items.length, 3);
  assert.ok(items.every((q) => q.text === sentence && q.page === 3));
  assert.equal(new Set(items.map((q) => q.angle)).size, 3);
});

test('답변의 수치, 원인, 직접 실행한 행동에 맞게 보완점을 안내한다', () => {
  assert.match(coaching('개선율 30%', 'results').join(' '), /비교 기간/);
  assert.match(coaching('오류를 고쳤습니다.', 'recovery').join(' '), /같은 문제/);
  assert.match(coaching('팀이 설계를 바꿨습니다.', 'choice').join(' '), /직접 한 행동/);
  assert.match(coaching('기존 문제를 해결하려고 제가 설계를 바꿔 전년 대비 비용을 5% 절감했습니다.', 'results').join(' '), /1분/);
});
