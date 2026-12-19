import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { appendInterview, careerInterview } from '../../shared/careerInterview.js';
import { AiNotConfiguredError } from '../ai/types.js';
import { Store } from '../db.js';
import { careerModule } from './index.js';

const project = { kind: 'projects', name: '테스트 배포', detail: '릴리스 승인 담당', comment: '내부 메모' } as const;

test('이미 답한 항목을 제외하고 수치가 있는 성과의 비교 기준을 확인한다', () => {
  const plan = careerInterview(project);
  assert.deepEqual(plan.missing, ['action', 'result', 'reflection', 'source']);
  assert.deepEqual(plan.request, { kind: 'projects', topic: '배포', fields: ['action', 'result', 'reflection'] });
  const answers = { action: ' 작업 절차 자동화 ', result: '소요 시간 30% 단축', reflection: '  ', source: '점검 보고서' };
  assert.ok(careerInterview(project, answers).missing.includes('basis'));
  assert.ok(!careerInterview(project, { result: '10분에서 7분으로 단축' }).missing.includes('basis'));
  assert.deepEqual(careerInterview(project, answers).request, plan.request);
  const updated = appendInterview(project.detail, project.comment, answers);
  assert.deepEqual(updated, {
    detail: '릴리스 승인 담당\n수행 내용 · 작업 절차 자동화\n성과 · 소요 시간 30% 단축',
    comment: '내부 메모\n근거 자료 · 점검 보고서',
  });
  assert.deepEqual(careerInterview({ ...project, ...updated }).missing, ['basis', 'reflection']);
  const reviewed = appendInterview(updated.detail, updated.comment, { basis: '직전 분기 10분에서 7분', reflection: '검증 자동화의 중요성' });
  assert.deepEqual(careerInterview({ ...project, ...reviewed }).missing, []);
  assert.deepEqual(appendInterview(updated.detail, updated.comment, { action: '   ' }), updated);
});

test('학력과 자격증은 기록 종류에 맞는 질문을 하며 근거는 코멘트에서만 찾는다', () => {
  const item = { ...project, detail: '전산학과 학사\n출처 · 수료증' };
  assert.deepEqual(careerInterview({ ...item, kind: 'education' }).missing, ['reflection', 'source']);
  const certificate = careerInterview({ ...project, kind: 'certifications', comment: '증빙: 확인서' });
  assert.deepEqual(certificate.missing, ['issuer', 'action']);
  assert.match(certificate.questions.action, /자격/);
});

test('허용된 분류와 주제, 질문 항목만 AI에 전송하고 실패, 민감한 질문, 잘못된 응답은 기본 질문으로 대체한다', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'dym-interview-'));
  const store = Store.open(dataDir);
  t.after(() => {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const prompts: string[] = [];
  let text = '';
  const app = careerModule.routes({
    store,
    db: store.db,
    config: { host: '127.0.0.1', account: null, dataDir },
    ai: {
      async complete(request) {
        prompts.push(request.prompt);
        if (!text) throw new AiNotConfiguredError();
        return { text, providerId: 'test', model: null };
      },
    },
  });
  const post = (value: unknown) => app.request('/interview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  const { request } = careerInterview(project);
  for (const extra of [
    { detail: project.detail },
    { comment: project.comment },
    { topic: project.name },
    { fields: ['source'] },
    { fields: ['role', 'role'] },
    { kind: 'test' },
  ]) {
    assert.equal((await post({ ...request, ...extra })).status, 400);
  }
  assert.equal(prompts.length, 0);
  const good = '배포 과정에서 어떤 도구를 사용했나요?';
  for (text of ['', '잘못된 응답', '{"action":"인증 번호를 알려주실래요?"}', '{"source":"무슨 자료인가요?"}', '{"action":"https://example.invalid"}']) {
    const response = await post(request);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { questions: {} });
  }
  text = JSON.stringify({ role: '어떤 역할을 맡았나요?', action: good });
  assert.deepEqual(await (await post(request)).json(), { questions: { action: good } });
  assert.ok(prompts.length > 0);
  for (const prompt of prompts)
    assert.deepEqual(JSON.parse(prompt), {
      kind: '프로젝트',
      topic: '배포',
      fields: { action: '수행 내용', result: '성과', reflection: '배운 점' },
    });
});
