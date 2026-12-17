import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CareerGraph } from '../../shared/career.js';
import { careerMaterial } from './careerMaterial.js';
test('채팅에서 요청·공고·연결 기록을 우선하고 코멘트와 원문은 제외한다', () => {
  const graph: CareerGraph = {
    categories: [],
    items: Array.from({ length: 98 }, (_, i) => ({
      id: String(i),
      name: `예시 항목 ${i}`,
      detail: '가'.repeat(1000),
      kind: 'projects',
      categoryId: 'projects',
      categoryName: '프로젝트',
      comment: '개인 코멘트',
    })),
    links: [{ from: '96', to: '95', label: '사용 기술' }],
  };
  graph.items[96]!.detail = '자동 결산 시스템';
  graph.items[96]!.period = { start: '2024-01', end: '', ongoing: true };
  graph.items[96]!.originalDetail = '폐기한 내용';
  graph.items[97]!.detail = 'Kubernetes 운영';
  const material = careerMaterial(graph, '결산 시스템 중심으로', { title: '인프라', description: 'Kubernetes' });
  assert(material.length <= 12000);
  assert.doesNotMatch(material, /개인 코멘트|폐기한 내용/);
  const { career } = JSON.parse(material);
  assert.equal(career[0][1], '예시 항목 96');
  assert.equal(career[0][2], '2024.01 ~ 현재');
  assert.match(career[0][4], /사용 기술 → 예시 항목 95/);
  assert.equal(career[1][3], 'Kubernetes 운영');
  assert.equal(career[2][1], '예시 항목 95');
});
