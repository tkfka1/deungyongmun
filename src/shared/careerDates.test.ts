import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CareerKind, SavedCareerItem } from './career.js';
import { careerPeriod, employmentMonths, isCareerDate, periodLabel, renewal } from './careerDates.js';

function item(detail: string, kind: CareerKind = 'experience'): SavedCareerItem {
  return { id: 'entry', name: '기록', categoryId: kind, categoryName: kind, kind, detail, comment: '' };
}

test('날짜의 정밀도와 실제 달력 날짜를 검증한다', () => {
  for (const date of ['1990', '2011-12', '2000-02-29']) assert.ok(isCareerDate(date), date);
  for (const date of ['', '0000', '202001', '2020-2', '2020.01', '2020-00', '2020-13', '1900-02-29', '2001-04-31', '2000-12-00']) {
    assert.equal(isCareerDate(date), false, date);
  }
});

test('기존 기록의 선두 기간을 표시하고, 본문에 섞인 다른 연도나 불확실한 종료일은 사용하지 않는다', () => {
  assert.deepEqual(careerPeriod(item('2021.3 ~ 2021.06.15. 자료 작성 2022.07.07')), { start: '2021-03', end: '2021-06-15', ongoing: false });
  assert.deepEqual(careerPeriod(item('근무 기간: 2018년 9월부터 현재까지')), { start: '2018-09', end: '', ongoing: true });
  assert.deepEqual(careerPeriod(item('2018-09 ~ 재직 중.')), { start: '2018-09', end: '', ongoing: true });
  assert.deepEqual(careerPeriod(item('2020.10 ~', 'projects')), { start: '2020-10', end: '', ongoing: false });
  assert.deepEqual(careerPeriod(item('2020.10 운영 중인 서비스 개선', 'projects')), { start: '2020-10', end: '', ongoing: false });
  assert.deepEqual(careerPeriod(item('2019 팀 프로젝트', 'custom')), { start: '2019', end: '', ongoing: false });
  for (const detail of ['버전 2021.01', '2023.13', '2023.02.29', '201912345', '2022.06~2021.09', '2019.12.345', '2023명']) {
    assert.equal(careerPeriod(item(detail)), undefined, detail);
  }
});

test('취득·만료일과 학력·재직 날짜를 분류별로 구분한다', () => {
  assert.deepEqual(careerPeriod(item('2019.03.10 발급. 첨부본에 표시된 만료일 2022.03.10.', 'certifications')), {
    start: '2019-03-10',
    end: '2022-03-10',
    ongoing: false,
  });
  assert.deepEqual(careerPeriod(item('졸업일 2019.02.14.', 'education')), { start: '', end: '2019-02-14', ongoing: false });
  assert.deepEqual(careerPeriod(item('입사일 2017.08. 퇴사일 2018.07.')), { start: '2017-08', end: '2018-07', ongoing: false });
  assert.equal(careerPeriod(item('자료 만료일 2022.02.01.', 'projects')), undefined);
});

test('직접 입력한 기간과 의도적으로 비운 기간을 원문보다 우선한다', () => {
  const entry = item('2022.01 ~ 현재');
  for (const period of [
    { start: '2022-03', end: '2023', ongoing: false },
    { start: '', end: '', ongoing: false },
  ]) {
    assert.deepEqual(careerPeriod({ ...entry, period }), period);
  }
  assert.equal(periodLabel({ start: '2022-03', end: '2023-01-31', ongoing: false }), '2022.03 ~ 2023.01.31');
  assert.equal(periodLabel({ start: '2022-03', end: '', ongoing: true }), '2022.03 ~ 현재');
  assert.equal(periodLabel({ start: '', end: '2023-01', ongoing: false }), '2023.01까지');
  assert.equal(periodLabel({ start: '2019', end: '', ongoing: false }), '2019');
  assert.equal(periodLabel({ start: '', end: '', ongoing: false }), '');
});

test('재직 월을 합칠 때 겹치는 달은 한 번만 세고 불확실한 기간과 미래 날짜를 제외한다', () => {
  const entries = [
    item('2020.11 ~ 2021.02'),
    item('2020.12 ~ 2021.01'),
    item('2020.10 ~ 2020.11 인턴'),
    item('2021.04.30 ~ 2021.05.01'),
    item('2021.05 ~ 재직 중'),
    item('2016 ~ 2018'),
    item('2017.01 ~ 2018'),
    item('2019.01 ~'),
    item('2018.01 ~ 2022.01', 'projects'),
    item('2021.06.12 ~ 2022.01'),
  ];
  assert.equal(employmentMonths(entries, '2021-06-10'), 8);
  assert.equal(employmentMonths(entries, '2021-04-10'), 5);
  assert.equal(employmentMonths([item('2022.02 ~ 2022.10')], '2022-03-01'), 2);
  assert.equal(employmentMonths([], '2022-01-01'), 0);
});

test('만료일의 정밀도에 맞춰 마지막 날까지 표시하고 날짜가 없으면 상태를 단정하지 않는다', () => {
  assert.equal(renewal('2024-02', '2024-02-29'), '90일 이내 만료');
  assert.equal(renewal('2024-02', '2024-03-01'), '만료일 경과');
  assert.equal(renewal('2024', '2024-12-31'), '90일 이내 만료');
  assert.equal(renewal('2024', '2025-01-01'), '만료일 경과');
  assert.equal(renewal('', '2024-12-31'), '');
});
