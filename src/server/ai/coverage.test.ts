import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Resume } from '../../shared/resume.js';
import { reviewCoverage } from './coverage.js';

test('coverage cites only real resume bullets and distinguishes an unverified named BI tool', () => {
  const resume: Resume = {
    version: 1,
    basics: { name: '샘플', links: [] },
    sections: [
      {
        id: 'projects',
        kind: 'projects',
        title: '프로젝트',
        entries: [{ id: 'report', title: '주간 리포팅', bullets: [{ id: 'report-sql', text: 'SQL로 주간 대시보드 데이터를 집계' }] }],
      },
    ],
  };
  const result = reviewCoverage(
    [
      { requirement: 'Power BI로 대시보드를 만든 경험', status: 'edited', evidenceIds: ['report-sql'] },
      { requirement: 'SQL 활용', status: 'edited', evidenceIds: ['report-sql', 'invented'] },
      { requirement: 'AWS 운영', status: 'cited', evidenceIds: ['invented'] },
    ],
    resume,
    [],
  );
  assert.deepEqual(
    result.map(({ status }) => status),
    ['partial', 'cited', 'missing'],
  );
  assert.deepEqual(result[1]?.evidence, [{ itemId: 'report-sql', text: 'SQL로 주간 대시보드 데이터를 집계' }]);
  assert.deepEqual(result[2]?.evidence, []);
});
