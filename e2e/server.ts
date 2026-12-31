// E2E 테스트 서버. 빌드된 화면(dist/web)과 실제 서버 코드를 쓰고, AI만 가짜로 바꾼다.
// 그래서 CI에서 AI 계정 없이도 체크 → 요청 → 제안 → 수락 흐름을 끝까지 시험할 수 있다.
// POST /__e2e/reset 은 데이터를 지우고 예시 이력서로 다시 시작한다 (테스트마다 호출).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import type { CompletionRequest, CompletionResult } from '../src/server/ai/types.js';
import { AiManager } from '../src/server/ai/manager.js';
import { createApp, fontDir } from '../src/server/app.js';
import { makeAccount } from '../src/server/config.js';
import { Store } from '../src/server/db.js';
import { startMuseSetup } from '../src/server/onboarding/index.js';
import { PdfRenderer } from '../src/server/pdf.js';
import { ProfileHub } from '../src/server/profiles.js';
import { IMPORT_SYSTEM_PROMPT } from '../src/server/profile/importer.js';
import { headingId } from '../src/shared/chatTargets.js';

const port = Number(process.env.E2E_PORT ?? 4799);
/** Muse 앱의 응답 주소(가짜). 서버와 다른 포트라야 hkaimcp가 허용한다.
 * Chromium은 서버 리다이렉트(303) 뒤의 요청을 Playwright route로 가로채지 않으므로 이 포트에서 실제로 답한다. */
export const MUSE_CALLBACK = `http://127.0.0.1:${port + 1}/callback`;
createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('OK');
}).listen(port + 1, '127.0.0.1');

/** 채팅 요청에 돌려줄 답. 안전한 제안 1건, 새 숫자가 들어가 「확인 필요」가 되는 제안 1건, 선택지 질문 1개. */
export const CHAT_REPLY = {
  message: '체크한 두 문장을 짧게 다듬었습니다.',
  proposals: [
    { itemId: 'b-paynote-1', after: 'Spring Boot·Kotlin 정산 시스템 개발과 운영', reason: '연결어를 줄였습니다', requirement: null, evidence: [] },
    {
      itemId: 'b-paynote-4',
      after: 'Kafka 이벤트 연동을 주도해 정산 누락 장애 월 3건 → 0건, Kubernetes 운영',
      reason: '성과를 앞에 두었습니다',
      requirement: null,
      evidence: [],
    },
  ],
  questions: [{ itemId: 'b-paynote-4', question: 'Kafka 도입을 주도하셨나요?', choices: ['네, 주도했습니다', '팀원으로 참여했습니다'] }],
};

const IMPORT_REPLY = {
  version: 1,
  basics: { name: '이가상', headline: '프론트엔드 개발자', links: [] },
  sections: [
    {
      id: 'x',
      kind: 'experience',
      title: '경력',
      entries: [{ id: 'x', title: '가상회사', period: '2023.01 – 현재', bullets: [{ id: 'x', text: 'React 관리자 화면 개발' }] }],
    },
  ],
};

class FakeAi extends AiManager {
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    await new Promise((r) => setTimeout(r, 1000)); // 진행 중 화면을 확인할 수 있게 1초 기다린다
    // 모델을 명시한 공고 목록 분석에서만 성공한다. 개별 요건 검토는 기존의 잘못된 응답도 시험한다.
    if (req.system?.startsWith('채용 공고의 직무 요건') && req.providerId === 'claude' && req.model === 'sonnet') {
      return {
        text: JSON.stringify({ requirements: [{ index: 0, kind: 'required' }] }),
        providerId: req.providerId,
        model: req.model,
        reportedModel: 'claude-sonnet-example',
      };
    }
    if (req.prompt.includes('<revision>')) {
      const proposals = [
        { itemId: headingId('s-proj', 'e-recon'), after: '사내 정산 대사 자동화', reason: '도구의 목적을 드러냅니다.' },
        {
          itemId: 'b-recon-1',
          after: 'Python으로 PG사 정산 파일과 내부 원장을 비교해 수작업 대사 시간을 주 6시간에서 30분으로 단축',
          reason: '과정과 결과를 연결합니다.',
        },
      ].map((p) => ({ ...p, evidence: [p.itemId] }));
      return { text: JSON.stringify({ proposals }), providerId: 'claude', model: null };
    }
    const reply =
      req.system === IMPORT_SYSTEM_PROMPT
        ? IMPORT_REPLY
        : req.system?.startsWith('사용자가 던진 경력 메모')
          ? {
              items: [
                { kind: 'projects', name: '정산 배치', detail: '장애 대응' },
                { kind: 'skills', name: 'Kotlin', detail: '' },
              ],
              links: [{ from: 0, to: 1, label: '사용 기술' }],
            }
          : CHAT_REPLY;
    const text = JSON.stringify(
      req.system?.startsWith('채용공고의 링크 본문')
        ? { company: '테스트 회사', title: '백엔드 개발자', description: 'Kotlin 백엔드 개발자를 채용합니다.' }
        : reply,
    );
    return { text, providerId: 'claude', model: null };
  }
}

const pdf = new PdfRenderer(fontDir());
let dataDir = '';
let store: Store | null = null;
let hub: ProfileHub | null = null;
let app: ReturnType<ProfileHub['root']>;

function reset(options = new URLSearchParams()) {
  const agentMode = options.get('agent') === '1';
  const oauth = agentMode && options.get('muse') === '1';
  // 앞 테스트의 요청이 아직 돌고 있을 수 있으니 이전 DB는 조금 뒤에 닫는다.
  const old = { store, hub, dataDir };
  if (old.store)
    setTimeout(() => {
      old.hub?.close();
      old.store?.close();
      rmSync(old.dataDir, { recursive: true, force: true });
    }, 5000).unref();
  dataDir = mkdtempSync(join(tmpdir(), 'dym-e2e-'));
  store = Store.open(dataDir);
  store.seedIfEmpty();
  // claude CLI가 설치된 것처럼 보이게 하고 켜 둔다. 실제 실행은 FakeAi.complete가 대신한다.
  const ai = agentMode ? undefined : new FakeAi(store.db, (command) => (command === 'claude' ? '/usr/bin/claude' : null));
  const origin = `http://127.0.0.1:${port}`;
  const config = { host: '127.0.0.1', account: oauth ? makeAccount('e2e', 'local-test-only') : null, dataDir, ...(oauth && { mcpOrigin: origin }) };
  hub = new ProfileHub({
    config,
    store,
    pdf,
    ai,
    createApp: (s, publish) => createApp({ config, store: s, pdf, ai, publish }),
    // 외부에 접속하지 않고 클라이언트 정보 문서만 대체한다. 승인, 코드 교환, 권한 판별은 실제 서버가 처리한다.
    clientDocuments: {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: async ({ url }) => {
        // hkaimcp는 서버 자신의 origin으로 돌아오는 redirect를 막는다. 테스트는 다른 루프백 포트를 쓰고 브라우저에서 가로챈다.
        const metadata = { client_id: url.href, client_name: 'Muse', redirect_uris: [MUSE_CALLBACK], token_endpoint_auth_method: 'none' };
        return { status: 200, body: JSON.stringify(metadata), headers: {} };
      },
    },
  });
  if (options.get('existing') === '1') {
    store.db.prepare("INSERT INTO profiles (id,name,color,created_at) VALUES ('existing','새 프로필','jade',?)").run(new Date().toISOString());
    startMuseSetup(hub.storeFor('existing').db);
  }
  app = hub.root();
  hub.appFor('default'); // 표를 만든다 (migrate)
  ai?.saveSetting('claude', { enabled: true });
  ai?.setDefault('claude');
  // 기본은 처음 설정을 마친 상태. 처음 설정 테스트만 ?onboarding=1로 초기화한다.
  if (options.get('onboarding') !== '1') store.db.prepare("INSERT INTO app_settings (key, value) VALUES ('onboarding.done', 'e2e')").run();
}
reset();

serve(
  {
    hostname: '127.0.0.1',
    port,
    fetch: (req) => {
      const url = new URL(req.url);
      if (url.pathname === '/__e2e/reset' && req.method === 'POST') {
        reset(url.searchParams);
        return new Response(null, { status: 204 });
      }
      return app.fetch(req);
    },
  },
  () => console.log(`e2e server http://127.0.0.1:${port}`),
);

const stop = async () => {
  await pdf.close();
  hub?.close();
  store?.close();
  rmSync(dataDir, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
