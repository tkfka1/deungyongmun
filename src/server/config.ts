// 실행 옵션: 명령줄 인자 > 환경변수 > 기본값.
import { createHmac, randomBytes, scryptSync } from 'node:crypto';
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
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
  mcpOrigin?: string;
}

export interface Account {
  username: string;
  salt: Buffer;
  passwordHash: Buffer;
  sessionKey: Buffer;
  passwordFile?: string;
  sessionSecretFile?: string;
}

function sessionKey(secret: Buffer, username: string, password: string): Buffer {
  return createHmac('sha256', secret)
    .update(JSON.stringify(['dym-session', username, password]))
    .digest();
}

function readSessionSecret(file: string): Buffer {
  if (!existsSync(file)) {
    const pending = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    writeFileSync(pending, randomBytes(32), { mode: 0o600, flag: 'wx' });
    try {
      linkSync(pending, file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    } finally {
      unlinkSync(pending);
    }
  }
  chmodSync(file, 0o600);
  const secret = readFileSync(file);
  if (secret.length !== 32) throw new Error('세션 서명 키 파일이 올바르지 않습니다.');
  return secret;
}

export function makeAccount(username: string, password: string, passwordFile?: string): Account {
  const salt = randomBytes(16);
  return { username, salt, passwordHash: scryptSync(password, salt, 32), sessionKey: randomBytes(32), passwordFile };
}

export function validPassword(password: string): boolean {
  return password.length >= 4 && password.length <= 256 && !!password.trim() && !/[\r\n]/.test(password);
}

export function changeAccountPassword(account: Account, current: string, password: string): void {
  const file = account.passwordFile;
  const secretFile = account.sessionSecretFile;
  if (!file || !secretFile) throw new Error('비밀번호 파일이 설정되지 않았습니다.');
  const next = makeAccount(account.username, password, file);
  const pending = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  writeFileSync(pending, password + '\n', { mode: 0o600, flag: 'wx' });
  try {
    const secret = randomBytes(32);
    const pendingSecret = `${secretFile}.${randomBytes(8).toString('hex')}.tmp`;
    writeFileSync(pendingSecret, secret, { mode: 0o600, flag: 'wx' });
    try {
      renameSync(pendingSecret, secretFile);
    } catch (err) {
      unlinkSync(pendingSecret);
      throw err;
    }
    // 비밀번호 저장에 실패해도 현재 비밀번호와 새 서명 키로 다시 로그인할 수 있다.
    account.sessionKey = sessionKey(secret, account.username, current);
    next.sessionKey = sessionKey(secret, account.username, password);
    renameSync(pending, file);
  } catch (err) {
    unlinkSync(pending);
    throw err;
  }
  Object.assign(account, next);
}

export const HELP = `등용문 (deungyongmun): 프로필별 MCP 이력서 작업실

사용법:
  npm start -- [옵션]        (또는 node bin/deungyongmun.js [옵션])

옵션:
  --host <주소>      접속을 받을 주소 (기본 ${DEFAULT_HOST}, 환경변수 HOST)
                     루프백 주소 이외에는 아이디와 비밀번호가 필요합니다.
  --port <번호>      포트 (기본 ${DEFAULT_PORT}, 환경변수 PORT)
  --data-dir <경로>  데이터 저장 위치 (기본 ~/.deungyongmun, 환경변수 DYM_DATA_DIR)
  DYM_USERNAME      로그인 아이디 (기본 admin)
  DYM_PASSWORD_FILE  비밀번호 파일 (기본 데이터 폴더의 auth-password, 최초 실행 시 생성)
  DYM_MCP_ORIGIN     MCP OAuth에 사용할 HTTPS 원본 주소 (설정한 경우에만 OAuth 활성화)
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
  if (!validPassword(password)) throw new Error('비밀번호 파일에 4~256자의 비밀번호를 한 줄로 저장하세요.');
  chmodSync(passwordFile, 0o600);
  return { password, passwordFile };
}

function mcpOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (
      (url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHost(url.hostname))) &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    )
      return url.origin;
  } catch {
    // The configured origin must be a complete URL, without an app path.
  }
  throw new Error('DYM_MCP_ORIGIN에 HTTPS 원본 주소를 입력하세요. 로컬 테스트에서는 루프백 HTTP를 사용할 수 있습니다.');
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
  const origin = mcpOrigin(env.DYM_MCP_ORIGIN);

  if (isLoopbackHost(host) && !env.DYM_USERNAME && !env.DYM_PASSWORD_FILE) {
    if (origin) throw new Error('MCP OAuth를 쓰려면 DYM_USERNAME 또는 DYM_PASSWORD_FILE로 로그인을 활성화하세요.');
    return { host, port, dataDir, account: null, passwordFile: null };
  }
  const username = env.DYM_USERNAME ?? 'admin';
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(username)) throw new Error('DYM_USERNAME에는 영문자, 숫자, 점, 밑줄, 하이픈을 쓸 수 있습니다.');
  const { password, passwordFile } = readPassword(dataDir, env.DYM_PASSWORD_FILE);
  const account = makeAccount(username, password, passwordFile);
  account.sessionSecretFile = join(dataDir, 'auth-session-key');
  account.sessionKey = sessionKey(readSessionSecret(account.sessionSecretFile), username, password);
  return { host, port, dataDir, account, passwordFile, ...(origin && { mcpOrigin: origin }) };
}
