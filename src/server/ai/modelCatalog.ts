import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ProviderPreset } from './catalog.js';

interface ModelOption {
  id: string;
  label: string;
}
const run = promisify(execFile);
const modelIdValid = /^[\w][\w./:@+ -]{0,127}$/;
export const isModelId = (value: unknown): value is string => typeof value === 'string' && modelIdValid.test(value);

function options(rows: unknown, parse: (row: Record<string, unknown>) => { id: unknown; label?: unknown } | null): ModelOption[] {
  if (!Array.isArray(rows)) return [];
  const result = new Map<string, ModelOption>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const item = parse(row);
    if (!item || !isModelId(item.id)) continue;
    result.set(item.id, { id: item.id, label: typeof item.label === 'string' ? item.label.slice(0, 100) : item.id });
  }
  return [...result.values()].slice(0, 250);
}

export async function cliModels(preset: ProviderPreset, env: NodeJS.ProcessEnv): Promise<ModelOption[]> {
  if (preset.id === 'claude')
    return [
      { id: 'sonnet', label: 'Claude Sonnet' },
      { id: 'opus', label: 'Claude Opus' },
      { id: 'haiku', label: 'Claude Haiku' },
    ];
  if (preset.id === 'codex') {
    const cachePath = join(env.CODEX_HOME || join(env.HOME || homedir(), '.codex'), 'models_cache.json');
    const result = JSON.parse(await readFile(cachePath, 'utf8'));
    return options(result.models, (row) => (row.visibility === 'list' ? { id: row.slug, label: row.display_name } : null));
  }
  if (preset.id === 'grok') {
    const { stdout } = await run(preset.command!, ['models'], { cwd: env.HOME || homedir(), env, timeout: 6000, maxBuffer: 64 * 1024 });
    return [...stdout.matchAll(/^\s*[-*]\s+(grok-[\w.-]+)(?:\s|$)/gm)].map((match) => ({ id: match[1]!, label: match[1]! }));
  }
  return [];
}

export async function apiModels(preset: ProviderPreset, baseUrl: string, key: string | null): Promise<ModelOption[]> {
  const base = baseUrl.replace(/\/+$/, '');
  if (!base || (preset.needsKey && !key)) return [];
  const headers: Record<string, string> = {};
  let url = base + '/models';
  if (preset.flavor === 'anthropic') {
    url = base + '/v1/models';
    headers['anthropic-version'] = '2023-06-01';
    if (key) headers['x-api-key'] = key;
  } else if (preset.flavor === 'gemini') {
    url = base + '/v1beta/models';
    if (key) headers['x-goog-api-key'] = key;
  } else if (key) headers.Authorization = 'Bearer ' + key;
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(7000), redirect: 'error' });
  if (!response.ok) throw new Error('Model catalog unavailable');
  const payload = (await response.json()) as { data?: unknown; models?: unknown };
  return preset.flavor === 'gemini'
    ? options(payload.models, (row) =>
        Array.isArray(row.supportedGenerationMethods) && row.supportedGenerationMethods.includes('generateContent') && typeof row.name === 'string'
          ? { id: row.name.replace(/^models\//, ''), label: row.displayName }
          : null,
      )
    : options(payload.data, (row) => ({ id: row.id, label: row.display_name ?? row.name }));
}
