// 실행 옵션: 명령줄 인자 > 환경변수 > 기본값.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const DEFAULT_PORT = 4747;
export const DEFAULT_HOST = '127.0.0.1';

export interface CliOptions {
  host?: string;
  port?: number;
  dataDir?: string;
  token?: string;
  help?: boolean;
  version?: boolean;
}

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  /** null이면 인증 없이 연다 (루프백 전용일 때만). */
  token: string | null;
  /** 토큰을 새로 만들었으면 true. 시작 메시지에 로그인 주소를 보여 준다. */
  tokenGenerated: boolean;
}

export const HELP = `등용문 (deungyongmun): 로컬 AI 이력서 작업실

사용법:
  npm start -- [옵션]        (또는 node bin/deungyongmun.js [옵션])

옵션:
  --host <주소>      접속을 받을 주소 (기본 ${DEFAULT_HOST}, 환경변수 HOST)
                     0.0.0.0 처럼 외부에 열면 접속 토큰이 필수입니다.
  --port <번호>      포트 (기본 ${DEFAULT_PORT}, 환경변수 PORT)
  --data-dir <경로>  데이터 저장 위치 (기본 ~/.deungyongmun, 환경변수 DYM_DATA_DIR)
  --token <값>       접속 토큰을 직접 지정 (환경변수 DYM_TOKEN). 없으면 자동 생성
  -h, --help         도움말
  -v, --version      버전
`;

export function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {};
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    const [flag, inline] = raw.startsWith('--') && raw.includes('=') ? [raw.slice(0, raw.indexOf('=')), raw.slice(raw.indexOf('=') + 1)] : [raw, undefined];
    const value = () => {
      const v = inline ?? argv[++i];
      if (v === undefined || v === '') throw new Error(`${flag} 옵션에 값이 필요합니다.`);
      return v;
    };
    switch (flag) {
      case '--host':
        opts.host = value();
        break;
      case '--port': {
        const v = value();
        const n = Number(v);
        if (!/^\d+$/.test(v) || n < 1 || n > 65535) throw new Error(`포트는 1~65535 사이 숫자여야 합니다: ${v}`);
        opts.port = n;
        break;
      }
      case '--data-dir':
        opts.dataDir = value();
        break;
      case '--token':
        opts.token = value();
        break;
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '-v':
      case '--version':
        opts.version = true;
        break;
      default:
        throw new Error(`알 수 없는 옵션입니다: ${raw}\n\n${HELP}`);
    }
  }
  return opts;
}

export function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
}

export function defaultDataDir(): string {
  return join(homedir(), '.deungyongmun');
}

export function ensureDataDir(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
}

const MIN_TOKEN_LENGTH = 16;

/** 외부에 열 때 쓸 토큰을 정한다. 지정값이 없으면 데이터 폴더에 저장된 토큰을 쓰거나 새로 만든다. */
function resolveToken(dataDir: string, explicit: string | undefined): { token: string; generated: boolean } {
  if (explicit) {
    if (explicit.length < MIN_TOKEN_LENGTH) throw new Error(`접속 토큰은 ${MIN_TOKEN_LENGTH}자 이상이어야 합니다.`);
    return { token: explicit, generated: false };
  }
  const file = join(dataDir, 'auth-token');
  if (existsSync(file)) {
    const saved = readFileSync(file, 'utf8').trim();
    if (saved.length >= MIN_TOKEN_LENGTH) return { token: saved, generated: false };
  }
  const token = randomBytes(24).toString('base64url');
  writeFileSync(file, token + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
  return { token, generated: true };
}

export function resolveConfig(opts: CliOptions, env: NodeJS.ProcessEnv = process.env): Config {
  const host = opts.host ?? env.HOST ?? DEFAULT_HOST;
  const envPort = env.PORT ? Number(env.PORT) : undefined;
  if (envPort !== undefined && !(Number.isInteger(envPort) && envPort >= 1 && envPort <= 65535)) {
    throw new Error(`PORT 환경변수가 올바르지 않습니다: ${env.PORT}`);
  }
  const port = opts.port ?? envPort ?? DEFAULT_PORT;
  const dataDir = resolve(opts.dataDir ?? env.DYM_DATA_DIR ?? defaultDataDir());
  ensureDataDir(dataDir);

  const explicitToken = opts.token ?? env.DYM_TOKEN;
  // 루프백이라도 토큰을 직접 지정하면 인증을 켠다.
  if (isLoopbackHost(host) && !explicitToken) {
    return { host, port, dataDir, token: null, tokenGenerated: false };
  }
  const { token, generated } = resolveToken(dataDir, explicitToken);
  return { host, port, dataDir, token, tokenGenerated: generated };
}
