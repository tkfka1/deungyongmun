import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { findPreset } from './catalog.js';
import { readClaudeResult } from './headless.js';
import { AiManager, migrateAi } from './manager.js';

function manager(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateAi(db);
  return new AiManager(db);
}

test('Claude Code의 분석 응답에서 결과와 모델만 읽고 사용자가 고른 별칭과 구분한다', async (t) => {
  const m = manager(t);
  const preset = findPreset('claude')!;
  const previous = { command: preset.command, args: preset.args };
  t.after(() => {
    Object.assign(preset, previous);
  });
  preset.command = process.execPath;
  const fake = `
    process.stdin.resume();
    const args = process.argv;
    if (!args.includes('--tools') || args[args.indexOf('--tools')+1] !== '' || !args.includes('--strict-mcp-config') || !args.includes('--no-session-persistence')) process.exit(2);
    const json = args[args.indexOf('--output-format')+1] === 'json';
    const result = JSON.stringify({requirements:[]});
    process.stdout.write(json ? JSON.stringify({type:'result', subtype:'success', result, modelUsage:{'claude-example-v1':{}}, session_id:'private'}) : result);
  `;
  preset.args = ['-e', fake, '--', ...previous.args!];
  m.saveSetting('claude', { enabled: true });
  const req = { providerId: 'claude', prompt: '테스트', reportModel: true };
  const chunks: string[] = [];
  const text = '{"requirements":[]}';
  const response = await m.complete({ ...req, onChunk: (chunk) => chunks.push(chunk) });
  assert.deepEqual(response, { text, providerId: 'claude', model: null, reportedModel: 'claude-example-v1' });
  assert.deepEqual(chunks, [text]);
  assert.deepEqual(await m.complete({ ...req, model: 'sonnet' }), { ...response, model: 'sonnet' });
  assert.deepEqual(await m.complete({ providerId: 'claude', prompt: '채팅' }), { text, providerId: 'claude', model: null });
});

test('응답 본문 안의 모델명, 일반 텍스트 및 복수 모델 응답은 특정 모델로 추정하지 않는다', () => {
  for (const text of ['본문', '{"modelUsage":{"fake":{}},"requirements":[]}']) assert.deepEqual(readClaudeResult(text), { text });
  const packet = { type: 'result', result: '내용', modelUsage: { first: {}, second: {} } };
  assert.equal(readClaudeResult(JSON.stringify(packet)).model, undefined);
  assert.throws(() => readClaudeResult(JSON.stringify({ ...packet, is_error: true })), /결과/);
});

test('HTTP 제공자가 밝힌 모델을 저장하되 잘못된 식별자나 비밀값은 버린다', async (t) => {
  const m = manager(t);
  let payload: unknown;
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(payload));
  for (const [id, body] of [
    ['openai', { model: 'api/v2', choices: [{ message: { content: '응답' } }] }],
    ['anthropic', { model: 'api/v2', content: [{ type: 'text', text: '응답' }] }],
    ['gemini-api', { modelVersion: 'api/v2', candidates: [{ content: { parts: [{ text: '응답' }] } }] }],
  ] as const) {
    m.saveSetting(id, { enabled: true, apiKey: 'fake-secret', model: 'api-latest' });
    payload = body;
    assert.deepEqual(await m.complete({ providerId: id, prompt: '테스트', reportModel: true }), {
      text: '응답',
      providerId: id,
      model: 'api-latest',
      reportedModel: 'api/v2',
    });
  }
  assert.equal(fetch.mock.callCount(), 3);
  for (const model of ['-x', 'a'.repeat(129), 'fake-secret', 'https://example.org', 'name@example.org', null, {}]) {
    payload = { model, choices: [{ message: { content: '응답' } }] };
    assert.equal((await m.complete({ providerId: 'openai', prompt: '테스트', reportModel: true })).reportedModel, undefined);
  }
});

test('ACP 세션 기본 모델은 설정값으로만 기록하고 직접 선택한 모델을 덮어쓰지 않는다', async (t) => {
  const m = manager(t);
  const preset = findPreset('kiro')!;
  const previous = { command: preset.command, args: preset.args };
  t.after(() => {
    Object.assign(preset, previous);
  });
  preset.command = process.execPath;
  preset.args = [
    '-e',
    `
    const input = require('node:readline').createInterface({input:process.stdin});
    input.on('line', (line)=>{
      const {id, method} = JSON.parse(line);
      const result = method === 'session/new' ? {sessionId:'fake',models:{currentModelId:'session-choice'}} : {};
      process.stdout.write(JSON.stringify({id,result,jsonrpc:'2.0'}) + '\\n');
    });
  `,
  ];
  m.saveSetting('kiro', { enabled: true });
  const req = { providerId: 'kiro', prompt: '테스트', reportModel: true, timeoutMs: 5000 };
  const response = await m.complete(req);
  assert.equal(response.model, 'session-choice');
  assert.equal(response.reportedModel, undefined);
  assert.equal((await m.complete({ ...req, model: 'other-choice' })).model, 'other-choice');
});
