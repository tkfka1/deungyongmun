// AI 관리자: 제공자 설정 저장, 설치 감지, 실행.
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { listAcpModels, runAcp } from './acp.js';
import { buildCliArgs, findPreset, PRESETS, type ProviderPreset } from './catalog.js';
import { apiModels, cliModels, isModelId } from './modelCatalog.js';
import { readClaudeResult, runHeadless } from './headless.js';
import { runAnthropic, runGemini, runOpenAiCompatible } from './http.js';
import { AiNotConfiguredError, type AiService, type CompletionRequest, type CompletionResult } from './types.js';

export interface ProviderSetting {
  providerId: string;
  enabled: boolean;
  model: string | null;
  apiKey: string | null;
  baseUrl: string | null;
}

/** 화면에 보내는 제공자 정보. API 키는 보내지 않는다. */
export interface ProviderView {
  id: string;
  kind: ProviderPreset['kind'];
  label: string;
  plan: string;
  setup: string;
  link: string;
  caution: string | null;
  command: string | null;
  installed: boolean | null;
  needsKey: boolean;
  enabled: boolean;
  isDefault: boolean;
  model: string | null;
  defaultModel: string | null;
  baseUrl: string | null;
  hasKey: boolean;
}

export function migrateAi(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_providers (
      provider_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      model TEXT,
      api_key TEXT,
      base_url TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

/** PATH에서 실행 파일을 찾는다. */
export function findExecutable(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const exts = process.platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const full = join(dir, command + ext);
      try {
        if (statSync(full).isFile()) {
          accessSync(full, constants.X_OK);
          return full;
        }
      } catch {
        /* 없음 */
      }
    }
  }
  return null;
}

/** 자식 프로세스에 넘길 환경변수. 등용문 접속 토큰은 넘기지 않는다. */
function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.DYM_TOKEN;
  return env;
}

const DEFAULT_TIMEOUT = 300_000;

export class AiManager implements AiService {
  constructor(
    private db: DatabaseSync,
    private detect: (command: string) => string | null = (c) => findExecutable(c),
  ) {}

  getSetting(id: string): ProviderSetting | null {
    const r = this.db.prepare('SELECT * FROM ai_providers WHERE provider_id = ?').get(id) as any;
    return r ? { providerId: r.provider_id, enabled: !!r.enabled, model: r.model, apiKey: r.api_key, baseUrl: r.base_url } : null;
  }

  saveSetting(id: string, patch: { enabled?: boolean; model?: string | null; apiKey?: string | null; baseUrl?: string | null }): void {
    if (!findPreset(id)) throw new Error('알 수 없는 제공자입니다.');
    const cur = this.getSetting(id) ?? { providerId: id, enabled: true, model: null, apiKey: null, baseUrl: null };
    const next = {
      enabled: patch.enabled ?? cur.enabled,
      model: patch.model === undefined ? cur.model : patch.model || null,
      apiKey: patch.apiKey === undefined ? cur.apiKey : patch.apiKey || null,
      baseUrl: patch.baseUrl === undefined ? cur.baseUrl : patch.baseUrl || null,
    };
    this.db
      .prepare(
        `INSERT INTO ai_providers (provider_id, enabled, model, api_key, base_url, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (provider_id) DO UPDATE SET enabled = excluded.enabled, model = excluded.model, api_key = excluded.api_key,
           base_url = excluded.base_url, updated_at = excluded.updated_at`,
      )
      .run(id, next.enabled ? 1 : 0, next.model, next.apiKey, next.baseUrl, new Date().toISOString());
  }

  removeSetting(id: string): void {
    this.db.prepare('DELETE FROM ai_providers WHERE provider_id = ?').run(id);
    if (this.getDefaultId() === id) this.db.prepare("DELETE FROM app_settings WHERE key = 'ai.default'").run();
  }

  getDefaultId(): string | null {
    const r = this.db.prepare("SELECT value FROM app_settings WHERE key = 'ai.default'").get() as { value: string } | undefined;
    return r?.value ?? null;
  }

  setDefault(id: string): void {
    if (!findPreset(id)) throw new Error('알 수 없는 제공자입니다.');
    if (!this.getSetting(id)) this.saveSetting(id, {});
    this.db.prepare("INSERT INTO app_settings (key, value) VALUES ('ai.default', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(id);
  }

  list(): ProviderView[] {
    const defaultId = this.getDefaultId();
    return PRESETS.map((p) => {
      const s = this.getSetting(p.id);
      return {
        id: p.id,
        kind: p.kind,
        label: p.label,
        plan: p.plan,
        setup: p.setup,
        link: p.link,
        caution: p.caution ?? null,
        command: p.command ?? null,
        installed: p.command ? this.detect(p.command) !== null : null,
        needsKey: !!p.needsKey,
        enabled: !!s?.enabled,
        isDefault: defaultId === p.id,
        model: s?.model ?? null,
        defaultModel: p.defaultModel ?? null,
        baseUrl: s?.baseUrl ?? p.baseUrl ?? null,
        hasKey: !!s?.apiKey,
      };
    });
  }

  /** 기본 제공자. 지정이 없으면 켜진 제공자 중 첫 번째. */
  private resolveProvider(id?: string): { preset: ProviderPreset; setting: ProviderSetting } {
    const chosen = id ?? this.getDefaultId();
    if (chosen) {
      const preset = findPreset(chosen);
      const setting = this.getSetting(chosen);
      if (preset && setting?.enabled) return { preset, setting };
      if (id) throw new Error('선택한 AI 제공자가 켜져 있지 않습니다. 설정에서 켜 주세요.');
    }
    for (const p of PRESETS) {
      const s = this.getSetting(p.id);
      if (s?.enabled) return { preset: p, setting: s };
    }
    throw new AiNotConfiguredError();
  }

  async models(id: string) {
    const { preset, setting } = this.resolveProvider(id);
    const current = setting.model ?? preset.defaultModel ?? null;
    if (preset.kind !== 'acp') {
      const custom = preset.kind === 'api' || !!preset.modelArgs;
      const list = preset.kind === 'api' ? apiModels(preset, setting.baseUrl ?? preset.baseUrl ?? '', setting.apiKey) : cliModels(preset, childEnv());
      const options: { id: string; label: string }[] = await list.catch(() => []);
      if (current && !options.some((item) => item.id === current)) options.unshift({ id: current, label: current });
      return { current, options, custom };
    }
    const result = await listAcpModels({ command: preset.command!, args: preset.args ?? [], env: childEnv(), timeoutMs: 12_000 });
    return { ...result, current: current ?? result.current, custom: false };
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const { preset, setting } = this.resolveProvider(req.providerId);
    if (req.image && preset.kind !== 'acp') throw new Error('이 AI 연결은 캡처 입력을 지원하지 않습니다.');
    if (req.model && preset.kind === 'cli' && !preset.modelArgs) throw new Error('이 CLI 연결은 채팅에서 모델을 바꿀 수 없습니다.');
    const model = req.model ?? setting.model ?? preset.defaultModel ?? null;
    const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT;
    const env = childEnv();
    let text: string;
    let reportedModel: string | undefined;
    let sessionModel: string | undefined;
    const safeModel = (value: unknown) => {
      if (!req.reportModel || !isModelId(value) || /[@\s]|:\/\//.test(value) || (setting.apiKey && value.includes(setting.apiKey))) return;
      return value;
    };
    const onModel = (value: unknown) => {
      reportedModel = safeModel(value);
    };

    if (preset.kind === 'api') {
      const baseUrl = setting.baseUrl ?? preset.baseUrl ?? '';
      if (!baseUrl) throw new Error(`${preset.label}: 서버 주소를 설정하세요.`);
      if (preset.needsKey && !setting.apiKey) throw new Error(`${preset.label}: API 키를 설정하세요.`);
      if (!model) throw new Error(`${preset.label}: 모델을 설정하세요.`);
      const opts = { system: req.system, prompt: req.prompt, model, apiKey: setting.apiKey ?? undefined, baseUrl, timeoutMs, signal: req.signal, onModel };
      text = preset.flavor === 'anthropic' ? await runAnthropic(opts) : preset.flavor === 'gemini' ? await runGemini(opts) : await runOpenAiCompatible(opts);
      req.onChunk?.(text);
    } else {
      // CLI 에이전트는 시스템 지시를 프롬프트 앞에 붙인다.
      const prompt = req.system ? `${req.system}\n\n---\n\n${req.prompt}` : req.prompt;
      if (preset.kind === 'cli') {
        const args = buildCliArgs(preset, model);
        const format = args.indexOf('--output-format');
        const captureClaude = req.reportModel && preset.id === 'claude' && format >= 0;
        if (captureClaude) args[format + 1] = 'json';
        text = await runHeadless({
          command: preset.command!,
          args,
          prompt,
          env,
          timeoutMs,
          signal: req.signal,
          onChunk: captureClaude ? undefined : req.onChunk,
          readOutFile: preset.readOutFile,
        });
        if (captureClaude) {
          const result = readClaudeResult(text);
          onModel(result.model);
          text = result.text;
          req.onChunk?.(text);
        }
      } else {
        text = await runAcp({
          command: preset.command!,
          args: preset.args ?? [],
          prompt,
          image: req.image,
          env,
          timeoutMs,
          signal: req.signal,
          onChunk: req.onChunk,
          model: model ?? undefined,
          onSessionModel(value) {
            sessionModel = safeModel(value);
          },
        });
      }
    }
    return { text: text.trim(), providerId: preset.id, model: model ?? sessionModel ?? null, ...(reportedModel && { reportedModel }) };
  }
}
