// HTTP API 제공자. 키는 사용자가 직접 넣는다.
export class HttpProviderError extends Error {}

export interface HttpRunOptions {
  system?: string;
  prompt: string;
  model: string;
  apiKey?: string;
  baseUrl: string;
  timeoutMs: number;
  signal?: AbortSignal;
  onModel?: (id: unknown) => void;
}

async function post(url: string, headers: Record<string, string>, body: unknown, opts: HttpRunOptions): Promise<any> {
  const signals = [AbortSignal.timeout(opts.timeoutMs)];
  if (opts.signal) signals.push(opts.signal);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.any(signals),
    });
  } catch (e) {
    const err = e as Error;
    if (err.name === 'TimeoutError') throw new HttpProviderError(`응답 시간이 초과되었습니다 (${Math.round(opts.timeoutMs / 1000)}초).`);
    throw new HttpProviderError(`연결하지 못했습니다: ${err.message}`);
  }
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 300);
    try {
      const j = JSON.parse(text);
      detail = j.error?.message ?? j.message ?? detail;
    } catch {
      /* 원문 사용 */
    }
    throw new HttpProviderError(`API 오류 (${res.status}): ${detail}`);
  }
  return JSON.parse(text);
}

const trimSlash = (u: string) => u.replace(/\/+$/, '');

/** OpenAI Chat Completions 호환 API (OpenAI, OpenRouter, DeepSeek, Groq, Ollama, LM Studio 등). */
export async function runOpenAiCompatible(opts: HttpRunOptions): Promise<string> {
  const messages = [...(opts.system ? [{ role: 'system', content: opts.system }] : []), { role: 'user', content: opts.prompt }];
  const headers: Record<string, string> = opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {};
  const j = await post(`${trimSlash(opts.baseUrl)}/chat/completions`, headers, { model: opts.model, messages }, opts);
  const content = j.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new HttpProviderError('응답 형식을 해석하지 못했습니다.');
  opts.onModel?.(j.model);
  return content;
}

export async function runAnthropic(opts: HttpRunOptions): Promise<string> {
  const j = await post(
    `${trimSlash(opts.baseUrl)}/v1/messages`,
    { 'x-api-key': opts.apiKey ?? '', 'anthropic-version': '2023-06-01' },
    { model: opts.model, max_tokens: 8192, system: opts.system, messages: [{ role: 'user', content: opts.prompt }] },
    opts,
  );
  const text = (j.content ?? [])
    .filter((b: any) => b.type === 'text')
    .map((b: any) => b.text)
    .join('');
  if (!text) throw new HttpProviderError('응답 형식을 해석하지 못했습니다.');
  opts.onModel?.(j.model);
  return text;
}

export async function runGemini(opts: HttpRunOptions): Promise<string> {
  const j = await post(
    `${trimSlash(opts.baseUrl)}/v1beta/models/${encodeURIComponent(opts.model)}:generateContent`,
    { 'x-goog-api-key': opts.apiKey ?? '' },
    {
      ...(opts.system ? { systemInstruction: { parts: [{ text: opts.system }] } } : {}),
      contents: [{ role: 'user', parts: [{ text: opts.prompt }] }],
    },
    opts,
  );
  const text = (j.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? '').join('');
  if (!text) throw new HttpProviderError('응답 형식을 해석하지 못했습니다.');
  opts.onModel?.(j.modelVersion);
  return text;
}
