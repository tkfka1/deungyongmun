import { serve } from '@hono/node-server';
import { createApp, fontDir, packageVersion } from './app.js';
import { HELP, isLoopbackHost, parseArgs, resolveConfig } from './config.js';
import { Store } from './db.js';
import { PdfRenderer } from './pdf.js';
import { ProfileHub } from './profiles.js';
import { AiManager } from './ai/manager.js';

function displayHost(host: string): string {
  if (host === '0.0.0.0' || host === '::') return 'localhost';
  return host.includes(':') ? `[${host}]` : host;
}

export async function main(argv: string[]): Promise<void> {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(HELP);
    return;
  }
  if (opts.version) {
    console.log(packageVersion());
    return;
  }

  const config = resolveConfig(opts);
  const store = Store.open(config.dataDir);
  store.seedIfEmpty();
  const pdf = new PdfRenderer(fontDir());
  const ai = new AiManager(store.db);
  const hub = new ProfileHub({ config, store, pdf, ai, createApp: (s, publish) => createApp({ config, store: s, pdf, ai, publish }) });
  const app = hub.root();

  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () => {
    const url = `http://${displayHost(config.host)}:${config.port}`;
    console.log(`\n  등용문 ${packageVersion()}`);
    console.log(`  주소:   ${url}`);
    console.log(`  데이터: ${config.dataDir}`);
    if (config.account) {
      console.log(`  아이디와 비밀번호로 로그인하세요.`);
      console.log(`  로그인: ${url}/login`);
      console.log(`  비밀번호 파일: ${config.passwordFile}`);
      if (!isLoopbackHost(config.host)) {
        console.log(`  외부에 열려 있습니다. 인터넷에 공개할 때는 HTTPS 리버스 프록시 뒤에 두세요.`);
      }
    }
    console.log('');
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') console.error(`포트 ${config.port}를 이미 쓰고 있습니다. --port 로 다른 포트를 지정하세요.`);
    else console.error(err.message);
    process.exit(1);
  });

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    server.close();
    await pdf.close();
    hub.close();
    store.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
