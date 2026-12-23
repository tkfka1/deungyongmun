import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DocumentDraft } from '../../shared/preparation.js';
import { draftWithEdits, editProblem } from '../../shared/draftEdits.js';
import { inspectDraft, consult } from './inspect.js';

const job = { title: '서버 개발', description: '필수 요건\nSQL 사용 경험\n우대 사항\n검색 기능 개발', experience: null };
const task = '주문을 조회할 때마다 상품을 따로 조회하던 코드를 수정해 한 번에 가져오도록 바꿨습니다.';
function sample(): DocumentDraft {
  return {
    kind: 'career',
    title: '문서',
    documentType: '경력기술서',
    data: {
      version: 1,
      basics: { name: '테스트이름', links: [], email: 'demo@example.org' },
      sections: [
        { id: 's', kind: 'projects', title: '작업', entries: [{ id: 'a', title: '주문 검색', bullets: [{ id: 'b', text: task }] }] },
        { id: 'c', kind: 'experience', title: '근무', entries: [{ id: 'd', title: '가상 기업', bullets: [] }] },
      ],
    },
    sources: { a: { name: '주문 검색', detail: `${task}\n내부 메모: 비공개 설명` }, d: { name: '가상 기업', detail: '' } },
  };
}

test('프로젝트 제목 수정과 검토는 자료 원본, 회사명, 자기소개서 문항을 보존한다', () => {
  const base = sample();
  const change = { a: '주문 조회 개선', b: '응답 시간을 5초 줄였습니다.' };
  assert.equal(editProblem([base], change), undefined);
  const invalid: Record<string, string>[] = [{ d: '다른 회사' }, { z: '타 사용자' }, { a: '한\n줄' }, { a: '자'.repeat(201) }];
  for (const edits of invalid) assert.ok(editProblem([base], edits));
  assert.ok(editProblem([{ ...base, kind: 'essay' }], change));
  const next = draftWithEdits(base, change);
  const report = inspectDraft(next, [next], job);
  assert.equal(report.source, 'draft');
  assert.ok(report.findings.some((f) => f.code === 'check-evidence' && f.itemId === 'b' && f.suggestion.includes('5초')));
  assert.equal(next.data.sections[0]!.entries[0]!.title, change.a);
  assert.deepEqual(base, sample());
});
test('서류끼리 겹치는 단락을 검토하고 고치면 지적을 지운다', () => {
  const doc = sample(),
    second = { ...sample(), kind: 'portfolio' as const };
  assert.ok(inspectDraft(doc, [doc, second], job).findings.some((f) => f.code === 'same-passage' && f.reason.includes('포트폴리오')));
  assert.ok(!inspectDraft(doc, [doc, draftWithEdits(second, { b: '검색 순서를 설명합니다.' })], job).findings.some((f) => f.code === 'same-passage'));
});
test('선택한 모델로 내용만 검토하고 누락·중복 위치, 사적 메모와 연락처를 배제한다', async () => {
  const doc = sample();
  const options = { providerId: 'fake', model: 'sample', signal: new AbortController().signal };
  const result = await consult(
    doc,
    job,
    {
      async complete(input) {
        assert.equal(input.model, options.model);
        assert.equal(input.providerId, options.providerId);
        assert.doesNotMatch(input.prompt, /example.org|테스트이름|비공개 설명/);
        assert.match(input.prompt, /주문 검색/);
        assert.match(input.system!, /채용담당자/);
        const item = { index: 1, perspective: 'practitioner', reason: '변경 범위를 알기 어렵습니다.', suggestion: '수정한 조회 조건을 적어 주세요.' };
        return {
          providerId: 'fake',
          model: null,
          text: JSON.stringify({ findings: [item, item, { ...item, index: 24 }, { ...item, index: 0, reason: '<script>글자</script>' }] }),
        };
      },
    },
    options,
  );
  assert.equal(result.length, 1);
  assert.equal(result[0]!.itemId, 'b');
  assert.deepEqual(doc, sample());
});

test('한 기록의 긴 근거를 한 번만 보내고 각 문장은 같은 근거를 참조한다', async () => {
  const doc = sample();
  doc.sources.a!.detail = `${task.repeat(90)}\n[개인 메모]\n- 2024.03 미공개 예산`;
  doc.data.sections[0]!.entries[0]!.bullets = Array.from({ length: 22 }, (_, i) => ({ id: String(i), text: task }));
  await consult(
    doc,
    job,
    {
      async complete({ prompt }) {
        assert.doesNotMatch(prompt, /미공개 예산/);
        const { sources, rows } = JSON.parse(prompt);
        assert.equal(sources.length, 1);
        assert.equal(rows.length, 23);
        assert.ok(rows.every((row: { source: number }) => row.source === 0));
        assert.ok(prompt.length < 10000);
        return { providerId: 'fake', model: null, text: JSON.stringify({ findings: [] }) };
      },
    },
    { providerId: 'fake', signal: new AbortController().signal },
  );
});
