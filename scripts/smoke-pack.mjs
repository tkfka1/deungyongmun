// 패키지로 묶어(npm pack) 빈 폴더에 설치하고, 실행해서 화면과 API가 뜨는지 확인한다.
// npm에 올리지는 않지만, 빌드 결과와 런타임 의존성만으로 실행되는지 보는 검사다.
// package.json의 files 누락, 빌드 결과 누락, 런타임 의존성 누락을 잡는다. 먼저 npm run build가 필요하다.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), 'dym-pack-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (args, cwd) => execFileSync(npm, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], shell: process.platform === 'win32' });

let server;
try {
  const [{ filename, files }] = JSON.parse(run(['pack', '--json', '--ignore-scripts', '--pack-destination', work], root));
  console.log(`묶음: ${filename} (파일 ${files.length}개)`);
  for (const must of ['bin/deungyongmun.js', 'dist/web/index.html', 'dist/server/cli.js']) {
    if (!files.some((f) => f.path === must)) throw new Error(`패키지에 ${must}가 없습니다.`);
  }

  writeFileSync(join(work, 'package.json'), '{"name":"smoke","private":true}');
  run(['install', '--no-audit', '--no-fund', join(work, filename)], work);
  const bin = join(work, 'node_modules', 'deungyongmun', 'bin', 'deungyongmun.js');
  console.log(`--version: ${execFileSync(process.execPath, [bin, '--version'], { encoding: 'utf8' }).trim()}`);

  const port = 4700 + Math.floor(Math.random() * 40);
  server = spawn(process.execPath, [bin, '--port', String(port), '--data-dir', join(work, 'data')], { stdio: 'inherit' });
  const base = `http://127.0.0.1:${port}`;
  let info;
  for (let i = 0; i < 50 && !info; i++) {
    await new Promise((r) => setTimeout(r, 200));
    info = await fetch(`${base}/api/info`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  if (!info) throw new Error('서버가 10초 안에 뜨지 않았습니다.');
  const html = await (await fetch(`${base}/`)).text();
  if (!html.includes('<div id="root">')) throw new Error('화면 index.html을 받지 못했습니다.');
  // 「누가 쓰나요?」에서 기본 프로필을 고른 것처럼 쿠키를 받아 쓴다.
  const sel = await fetch(`${base}/api/profiles/default/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const cookie = sel.headers.get('set-cookie')?.split(';')[0];
  if (!sel.ok || !cookie) throw new Error('기본 프로필을 고르지 못했습니다.');
  const resumes = await (await fetch(`${base}/api/resumes`, { headers: { cookie } })).json();
  if (!resumes.length) throw new Error('예시 이력서가 없습니다.');
  console.log(`smoke: 통과 (버전 ${info.version}, 이력서 ${resumes.length}개)`);
} finally {
  server?.kill();
  await new Promise((r) => setTimeout(r, 300));
  rmSync(work, { recursive: true, force: true });
}
