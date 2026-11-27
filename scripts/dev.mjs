// 개발 모드: API 서버(tsx watch)와 Vite 개발 서버를 함께 띄웁니다.
import { spawn } from 'node:child_process';

const apiPort = process.env.DYM_API_PORT ?? '4748';
const procs = [
  spawn('npx', ['tsx', 'watch', 'src/server/dev.ts', '--port', apiPort], { stdio: 'inherit' }),
  spawn('npx', ['vite'], { stdio: 'inherit', env: { ...process.env, DYM_API_PORT: apiPort } }),
];
const stop = () => procs.forEach((p) => p.kill());
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
