// 실행 옵션: 명령줄 인자 > 환경변수 > 기본값.
import { randomBytes, scryptSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const DEFAULT_PORT = 4747;
export const DEFAULT_HOST = '127.0.0.1';

export interface CliOptions {
  host?: string;
  port?: number;
  dataDir?: string;
  help?: boolean;
  version?: boolean;
}

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  account: Account | null;
  passwordFile: string | null;
}

export interface Account {
  username: string;
  salt: Buffer;
  passwordHash: Buffer;
  sessionKey: Buffer;
}

export function makeAccount(username: string, password: string): Account {
  const salt = randomBytes(16);
  return { username, salt, passwordHash: scryptSync(password, salt, 32), sessionKey: randomBytes(32) };
}

export const HELP = `등용문 (deungyongmun): 로컬 AI 이력서 작업실

사용법:
  npm start -- [옵션]        (또는 node bin/deungyongmun.js [옵션])

옵션:
  --host <주소>      접속을 받을 주소 (기본 ${DEFAULT_HOST}, 환경변수 HOST)
                     루프백 주소 이외에는 아이디와 비밀번호가 필요합니다.
  --port <번호>      포트 (기본 ${DEFAULT_PORT}, 환경변수 PORT)
  --data-dir <경로>  데이터 저장 위치 (기본 ~/.deungyongmun, 환경변수 DYM_DATA_DIR)
  DYM_USERNAME      로그인 아이디 (기본 admin)
  DYM_PASSWORD_FILE  비밀번호 파일 (기본 데이터 폴더의 auth-password, 최초 실행 시 생성)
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

function readPassword(dataDir: string, configuredFile: string | undefined): { password: string; passwordFile: string } {
  const passwordFile = configuredFile ? resolve(configuredFile) : join(dataDir, 'auth-password');
  if (!configuredFile && !existsSync(passwordFile)) {
    writeFileSync(passwordFile, randomBytes(24).toString('base64url') + '\n', { mode: 0o600, flag: 'wx' });
  }
  const password = readFileSync(passwordFile, 'utf8').replace(/\r?\n$/, '');
  if (password.length < 12 || password.length > 256 || !password.trim()) throw new Error('비밀번호 파일에 12~256자의 비밀번호를 한 줄로 저장하세요.');
  if (/[\r\n]/.test(password)) throw new Error('비밀번호 파일에는 비밀번호 한 줄만 저장하세요.');
  chmodSync(passwordFile, 0o600);
  return { password, passwordFile };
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

  if (isLoopbackHost(host) && !env.DYM_USERNAME && !env.DYM_PASSWORD_FILE) {
    return { host, port, dataDir, account: null, passwordFile: null };
  }
  const username = env.DYM_USERNAME ?? 'admin';
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(username)) throw new Error('DYM_USERNAME에는 영문자, 숫자, 점, 밑줄, 하이픈을 쓸 수 있습니다.');
  const { password, passwordFile } = readPassword(dataDir, env.DYM_PASSWORD_FILE);
  return { host, port, dataDir, account: makeAccount(username, password), passwordFile };
}
