// 개발용: 예시 이력서 + 가상 공고로 수정 제안을 실제 제공자에게 받아 본다.
// 사용법: npx tsx scripts/proposal-probe.ts <providerId> <jd 파일>
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { sampleResume } from '../src/shared/sample.js';
import { AiManager, migrateAi } from '../src/server/ai/manager.js';
import { buildPrompt, checkProposals, parseReply, SYSTEM_PROMPT } from '../src/server/ai/proposals.js';

async function main() {
  const [providerId = 'claude', jdFile] = process.argv.slice(2);
  const db = new DatabaseSync(':memory:');
  migrateAi(db);
  const m = new AiManager(db);
  m.saveSetting(providerId, { enabled: true });
  const job = jdFile ? { company: '가상 회사', title: 'Backend Engineer', description: readFileSync(jdFile, 'utf8') } : null;
  const checked = [
    { itemId: 'b-paynote-1', comment: '규모가 드러나게, 결제·정산 우대사항 겨냥' },
    { itemId: 'b-paynote-4', comment: '내가 주도했다는 게 보이게' },
    { itemId: 'b-bookmark-1', comment: 'LLM API 우대사항이랑 연결' },
  ];
  const t = Date.now();
  const r = await m.complete({
    providerId,
    system: SYSTEM_PROMPT,
    prompt: buildPrompt({ resume: sampleResume, job, checked, history: [], message: '체크한 곳을 공고에 맞게 다듬어줘' }),
  });
  const reply = parseReply(r.text);
  const { accepted, dropped } = checkProposals(
    sampleResume,
    reply.proposals,
    [],
    checked.map((c) => c.itemId),
  );
  console.log(`(${((Date.now() - t) / 1000).toFixed(1)}s)`, reply.message);
  for (const p of accepted)
    console.log(
      `- [${p.itemId}] ${p.before}\n  → ${p.after}\n  이유: ${p.reason} | 요구: ${p.requirement} | 확인필요: ${p.addsClaims} ${p.newNumbers} ${p.newTerms}`,
    );
  console.log('questions:', JSON.stringify(reply.questions));
  console.log('coverage:', reply.coverage.map((c) => `${c.status}:${c.requirement}`).join(' / '));
  console.log('dropped:', JSON.stringify(dropped));
}
main();
