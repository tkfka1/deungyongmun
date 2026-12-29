// 비대화(headless) 모드로 CLI를 한 번 실행하고 표준 출력을 답으로 받는다.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface HeadlessRunOptions {
  command: string;
  /** {OUT}은 결과 파일 경로로 바뀐다 (codex --output-last-message 용). */
  args: string[];
  prompt: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
  onChunk?: (text: string) => void;
  /** 결과를 표준 출력 대신 {OUT} 파일에서 읽는다. */
  readOutFile?: boolean;
}

export class HeadlessError extends Error {}

/** Claude Code의 JSON 응답에서 답변과 모델 이름만 추출한다. 여러 모델이 쓰였으면 하나로 단정하지 않는다. */
export function readClaudeResult(raw: string): { text: string; model?: string } {
  let result: { type?: unknown; is_error?: unknown; result?: unknown; modelUsage?: unknown } | null;
  try {
    result = JSON.parse(raw);
  } catch {
    return { text: raw };
  }
  // 구버전이 일반 텍스트나 생성된 JSON 본문만 출력하는 경우도 지원한다.
  if (result?.type !== 'result') return { text: raw };
  if (result.is_error || typeof result.result !== 'string') throw new HeadlessError('Claude Code가 결과를 반환하지 않았습니다.');
  const usage = result.modelUsage;
  const models = usage && typeof usage === 'object' && !Array.isArray(usage) ? Object.keys(usage) : [];
  return { text: result.result, model: models.length === 1 ? models[0] : undefined };
}

export async function runHeadless(opts: HeadlessRunOptions): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'dym-cli-'));
  const outFile = join(cwd, 'out.txt');
  const args = opts.args.map((a) => a.replaceAll('{OUT}', outFile));
  try {
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(opts.command, args, { cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d: string) => {
        out += d;
        if (!opts.readOutFile) opts.onChunk?.(d);
      });
      child.stderr.on('data', (d: string) => {
        err = (err + d).slice(-4000);
      });
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new HeadlessError(`응답 시간이 초과되었습니다 (${Math.round(opts.timeoutMs / 1000)}초).`));
      }, opts.timeoutMs);
      const onAbort = () => {
        child.kill('SIGTERM');
        reject(new HeadlessError('취소되었습니다.'));
      };
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      child.on('error', (e: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(new HeadlessError(e.code === 'ENOENT' ? `${opts.command} 명령을 찾을 수 없습니다. 설치되어 있는지 확인하세요.` : e.message));
      });
      child.on('close', async (code) => {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
        if (code !== 0) {
          // CLI마다 오류를 stdout/stderr 어디에 쓰는지 달라서 둘 다 보여 준다. 경고 줄은 뺀다.
          const lines = `${out}\n${err}`
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l && !/^warning:/i.test(l));
          const detail = lines.slice(-4).join(' ').slice(0, 500);
          return reject(new HeadlessError(`${opts.command} 실행 실패 (코드 ${code}): ${detail}`));
        }
        if (opts.readOutFile) {
          try {
            return resolve(await readFile(outFile, 'utf8'));
          } catch {
            return resolve(out);
          }
        }
        resolve(out);
      });
      child.stdin.end(opts.prompt);
    });
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}
