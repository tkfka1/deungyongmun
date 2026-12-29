// ACP(Agent Client Protocol) 클라이언트. Paseo와 같은 방식으로 로컬 에이전트 CLI를 붙인다.
// 사용자가 설치하고 로그인한 공식 CLI를 그대로 실행하므로 각자의 구독 계정으로 동작한다.
//
// 안전장치:
// - 빈 임시 폴더에서 실행한다.
// - 파일 읽기/쓰기, 터미널 기능을 알리지 않고, 권한 요청은 모두 거절한다.
// - 이력서와 공고는 데이터로만 전달하고, 도구를 쓰지 말라고 지시한다.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PromptImage } from './types.js';

const PROTOCOL_VERSION = 1;

interface JsonRpcMessage {
  jsonrpc: '2.0';
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface AcpRunOptions {
  command: string;
  args: string[];
  prompt: string;
  image?: PromptImage;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
  onChunk?: (text: string) => void;
  onSessionModel?: (id: string) => void;
  /** 세션 생성 뒤 모델 선택을 시도한다 (지원하는 에이전트만). */
  model?: string;
}

export class AcpError extends Error {}

/** 줄 단위 JSON-RPC 연결. */
class Connection {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private buffer = '';
  private closedError: Error | null = null;

  constructor(
    private child: ChildProcess,
    private onRequest: (method: string, params: any) => Promise<unknown>,
    private onNotification: (method: string, params: any) => void,
  ) {
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => this.feed(chunk));
  }

  private feed(chunk: string) {
    this.buffer += chunk;
    let nl: number;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(line);
      } catch {
        continue; // 로그 등 JSON이 아닌 출력은 무시
      }
      this.dispatch(msg);
    }
  }

  private dispatch(msg: JsonRpcMessage) {
    if (msg.method && msg.id !== undefined) {
      this.onRequest(msg.method, msg.params).then(
        (result) => this.write({ jsonrpc: '2.0', id: msg.id, result }),
        (err: Error) => this.write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: err.message } }),
      );
    } else if (msg.method) {
      this.onNotification(msg.method, msg.params);
    } else if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new AcpError(msg.error.message));
      else p.resolve(msg.result);
    }
  }

  private write(msg: JsonRpcMessage) {
    if (this.closedError || !this.child.stdin!.writable) return;
    this.child.stdin!.write(JSON.stringify(msg) + '\n');
  }

  request<T>(method: string, params: unknown): Promise<T> {
    if (this.closedError) return Promise.reject(this.closedError);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown) {
    this.write({ jsonrpc: '2.0', method, params });
  }

  close(err: Error) {
    if (this.closedError) return;
    this.closedError = err;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }
}

interface AcpSession {
  sessionId: string;
  models?: { currentModelId?: string; availableModels?: { modelId: string; name?: string }[] };
  configOptions?: { id: string; category?: string; currentValue?: string; options?: { value: string; name?: string }[] }[];
}

export interface AcpModels {
  current: string | null;
  options: { id: string; label: string }[];
}

export async function runAcp(opts: AcpRunOptions): Promise<string> {
  return (await executeAcp(opts)).text;
}

export async function listAcpModels(opts: Omit<AcpRunOptions, 'prompt'>): Promise<AcpModels> {
  return (await executeAcp({ ...opts, prompt: '' }, true)).models;
}

async function executeAcp(opts: AcpRunOptions, modelsOnly = false): Promise<{ text: string; models: AcpModels }> {
  const cwd = await mkdtemp(join(tmpdir(), 'dym-acp-'));
  let child: ChildProcess | null = null;
  let stderr = '';
  try {
    child = spawn(opts.command, opts.args, { cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (d: string) => {
      stderr = (stderr + d).slice(-4000);
    });

    let text = '';
    let sessionId: string | null = null;
    const configUpdates = new Map<string, AcpSession['configOptions']>();
    let onConfigUpdate: (() => void) | undefined;
    const conn = new Connection(
      child,
      async (method) => {
        if (method === 'session/request_permission') return { outcome: { outcome: 'cancelled' } };
        throw new Error(`등용문은 ${method}을(를) 지원하지 않습니다.`);
      },
      (method, params) => {
        if (method !== 'session/update') return;
        const u = params?.update;
        if (u?.sessionUpdate === 'config_option_update' && Array.isArray(u.configOptions)) {
          configUpdates.set(params.sessionId, u.configOptions);
          if (params.sessionId === sessionId) onConfigUpdate?.();
        }
        if (params?.sessionId !== sessionId) return;
        if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text' && typeof u.content.text === 'string') {
          text += u.content.text;
          opts.onChunk?.(u.content.text);
        }
      },
    );

    const exited = new Promise<never>((_, reject) => {
      child!.once('error', (e: NodeJS.ErrnoException) => {
        const err = new AcpError(e.code === 'ENOENT' ? `${opts.command} 명령을 찾을 수 없습니다. 설치되어 있는지 확인하세요.` : e.message);
        conn.close(err);
        reject(err);
      });
      child!.once('exit', (code) => {
        const err = new AcpError(`${opts.command}이(가) 종료되었습니다 (코드 ${code}). ${stderr.trim().split('\n').slice(-3).join(' ')}`.trim());
        conn.close(err);
        reject(err);
      });
    });
    exited.catch(() => {});

    const work = (async () => {
      const initialization = await conn.request<{ agentCapabilities?: { promptCapabilities?: { image?: boolean } } }>('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'deungyongmun', version: '0' },
      });
      if (opts.image && !initialization.agentCapabilities?.promptCapabilities?.image) {
        throw new AcpError('현재 AI 연결에서 캡처를 읽을 수 없습니다. 공고 본문을 붙여 넣어 주세요.');
      }
      const session = await conn.request<AcpSession>('session/new', {
        cwd,
        mcpServers: [],
      });
      sessionId = session.sessionId;
      const modelConfig = () =>
        [...(configUpdates.get(session.sessionId) ?? []), ...(session.configOptions ?? [])].find(
          (option) => option.category === 'model' || option.id === 'model',
        );
      const kiro = /(?:^|[\\/])kiro-cli(?:\.exe)?$/.test(opts.command);
      if (modelsOnly && kiro && !modelConfig() && !session.models) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2500);
          onConfigUpdate = () => {
            if (!modelConfig()) return;
            clearTimeout(timer);
            resolve();
          };
        });
      }
      const config = modelConfig();
      const models: AcpModels = {
        current: config?.currentValue ?? session.models?.currentModelId ?? null,
        options: (
          config?.options?.map(({ value, name }) => ({ id: value, label: name || value })) ??
          session.models?.availableModels?.map(({ modelId, name }) => ({ id: modelId, label: name || modelId })) ??
          []
        ).filter((option) => typeof option.id === 'string' && option.id),
      };
      if (modelsOnly) return { text: '', models };
      if (opts.model && opts.model !== models.current) {
        if (models.options.length && !models.options.some((option) => option.id === opts.model)) {
          throw new AcpError('이 연결에서 사용할 수 없는 모델입니다. 다른 모델을 선택해 주세요.');
        }
        if (config || (kiro && !session.models)) {
          const result = await conn.request<{ configOptions?: AcpSession['configOptions'] }>('session/set_config_option', {
            sessionId,
            configId: config?.id ?? 'model',
            value: opts.model,
          });
          const current = result.configOptions?.find((option) => option.id === (config?.id ?? 'model'))?.currentValue;
          if (current !== opts.model) throw new AcpError('AI 연결이 선택한 모델을 적용하지 못했습니다.');
        } else {
          await conn.request('session/set_model', { sessionId, modelId: opts.model });
        }
      }
      const res = await conn.request<{ stopReason?: string }>('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: opts.prompt }, ...(opts.image ? [{ type: 'image', ...opts.image }] : [])],
      });
      if (res?.stopReason === 'refusal') throw new AcpError('에이전트가 요청을 거절했습니다.');
      // ACP가 알려 준 세션 기본값은 실제 응답 모델과 구별한다.
      const current = modelConfig()?.currentValue ?? models.current;
      if (!opts.model && current) opts.onSessionModel?.(current);
      return { text, models };
    })();

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new AcpError(`응답 시간이 초과되었습니다 (${Math.round(opts.timeoutMs / 1000)}초).`)), opts.timeoutMs);
    });
    const aborted = new Promise<never>((_, reject) => {
      if (opts.signal?.aborted) reject(new AcpError('취소되었습니다.'));
      opts.signal?.addEventListener('abort', () => reject(new AcpError('취소되었습니다.')), { once: true });
    });
    try {
      return await Promise.race([work, exited, timeout, aborted]);
    } catch (e) {
      const tail = stderr.trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300);
      const msg = (e as Error).message;
      throw new AcpError(tail && !msg.includes(tail) ? `${msg} (${opts.command}: ${tail})` : msg);
    } finally {
      clearTimeout(timer);
      if (sessionId) conn.notify('session/cancel', { sessionId });
    }
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      setTimeout(() => child?.exitCode === null && child.kill('SIGKILL'), 2000).unref();
    }
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}
