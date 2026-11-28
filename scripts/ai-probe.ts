// 개발용: 설치된 AI 제공자를 실제로 한 번씩 불러 본다. 사용법: npx tsx scripts/ai-probe.ts claude grok qwen ...
import { DatabaseSync } from 'node:sqlite';
import { AiManager, migrateAi } from '../src/server/ai/manager.js';
const db = new DatabaseSync(':memory:');
migrateAi(db);
const m = new AiManager(db);
const ids = process.argv.slice(2);
console.log(
  'installed:',
  m
    .list()
    .filter((p) => p.installed)
    .map((p) => p.id)
    .join(', '),
);
async function main() {
  await Promise.all(
    ids.map(async (id) => {
      m.saveSetting(id, { enabled: true });
      const t = Date.now();
      try {
        const r = await m.complete({ providerId: id, system: '너는 간결하게 답한다.', prompt: '한 단어로만 답해: 대한민국의 수도는?', timeoutMs: 180000 });
        console.log(id, 'OK', ((Date.now() - t) / 1000).toFixed(1) + 's', JSON.stringify(r.text.slice(0, 80)));
      } catch (e) {
        console.log(id, 'FAIL', ((Date.now() - t) / 1000).toFixed(1) + 's', (e as Error).message.slice(0, 300));
      }
    }),
  );
}
main();
