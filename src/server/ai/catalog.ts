// AI 제공자 목록.
// - cli: 사용자가 설치하고 로그인한 공식 CLI를 비대화 모드로 실행 (구독 계정 사용)
// - acp: Agent Client Protocol을 지원하는 CLI (Paseo와 같은 방식, 구독 계정 사용)
// - api: API 키로 직접 호출
// ACP 명령은 Paseo의 ACP 제공자 목록(acp-provider-catalog.ts)을 참고했다.

export type ProviderKind = 'cli' | 'acp' | 'api';
export type ApiFlavor = 'openai' | 'anthropic' | 'gemini';

export interface ProviderPreset {
  id: string;
  kind: ProviderKind;
  label: string;
  /** 어떤 구독/요금제로 쓰는지 */
  plan: string;
  /** 설치·로그인 안내 */
  setup: string;
  link: string;
  /** cli/acp: 실행 파일 이름 (PATH에서 찾는다) */
  command?: string;
  /** cli/acp: 인자. cli는 {MODEL_ARGS} 자리에 모델 인자를 넣는다 */
  args?: string[];
  /** cli: 모델 지정 인자 */
  modelArgs?: (model: string) => string[];
  /** cli: 결과를 파일에서 읽는다 */
  readOutFile?: boolean;
  /** api */
  flavor?: ApiFlavor;
  baseUrl?: string;
  needsKey?: boolean;
  defaultModel?: string;
  /** 약관상 주의할 점 */
  caution?: string;
}

const cli = (p: Omit<ProviderPreset, 'kind'>): ProviderPreset => ({ kind: 'cli', ...p });
const acp = (p: Omit<ProviderPreset, 'kind'>): ProviderPreset => ({ kind: 'acp', ...p });
const api = (p: Omit<ProviderPreset, 'kind'>): ProviderPreset => ({ kind: 'api', needsKey: true, ...p });

export const PRESETS: ProviderPreset[] = [
  // ── 구독 CLI (비대화 모드) ──
  cli({
    id: 'claude',
    label: 'Claude Code',
    plan: 'Claude Pro / Max 구독 또는 Anthropic API',
    setup: 'npm i -g @anthropic-ai/claude-code 후 claude 실행해 로그인',
    link: 'https://docs.anthropic.com/en/docs/claude-code',
    command: 'claude',
    args: ['-p', '--output-format', 'text', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '{MODEL_ARGS}'],
    modelArgs: (m) => ['--model', m],
    caution: '구독 사용량에 포함됩니다. 다른 앱에서 Claude 구독을 쓰는 방식은 Anthropic 약관상 제한될 수 있으니 약관을 확인하세요.',
  }),
  cli({
    id: 'codex',
    label: 'Codex CLI',
    plan: 'ChatGPT Plus / Pro 구독 또는 OpenAI API',
    setup: 'npm i -g @openai/codex 후 codex login',
    link: 'https://developers.openai.com/codex/cli',
    command: 'codex',
    args: ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--ephemeral', '--color', 'never', '--output-last-message', '{OUT}', '{MODEL_ARGS}', '-'],
    modelArgs: (m) => ['--model', m],
    readOutFile: true,
  }),
  cli({
    id: 'grok',
    label: 'Grok Build',
    plan: 'SuperGrok / X Premium+ 구독',
    setup: 'Grok Build CLI 설치 후 grok 실행해 로그인',
    link: 'https://docs.x.ai/build/overview',
    command: 'grok',
    args: ['-p', '--disable-web-search', '--tools', '', '--no-subagents', '--max-turns', '1', '{MODEL_ARGS}'],
    modelArgs: (m) => ['--model', m],
  }),

  // ── 구독 CLI (ACP) ──
  acp({
    id: 'gemini',
    label: 'Gemini CLI',
    plan: 'Google 계정 (무료 한도) / Google AI Pro',
    setup: 'npm i -g @google/gemini-cli 후 gemini 실행해 로그인',
    link: 'https://geminicli.com',
    command: 'gemini',
    args: ['--acp'],
  }),
  acp({
    id: 'qwen',
    label: 'Qwen Code',
    plan: 'Qwen 계정 (무료 한도)',
    setup: 'npm i -g @qwen-code/qwen-code 후 qwen 실행해 로그인',
    link: 'https://qwenlm.github.io/qwen-code-docs/',
    command: 'qwen',
    args: ['--acp'],
  }),
  acp({
    id: 'copilot',
    label: 'GitHub Copilot CLI',
    plan: 'GitHub Copilot 구독',
    setup: 'npm i -g @github/copilot 후 copilot 실행해 로그인',
    link: 'https://github.com/features/copilot/cli',
    command: 'copilot',
    args: ['--acp'],
  }),
  acp({
    id: 'cursor',
    label: 'Cursor CLI',
    plan: 'Cursor 구독',
    setup: 'curl https://cursor.com/install -fsS | bash 후 cursor-agent login',
    link: 'https://docs.cursor.com/en/cli/overview',
    command: 'cursor-agent',
    args: ['acp'],
  }),
  acp({
    id: 'kiro',
    label: 'Kiro CLI',
    plan: 'Kiro 구독 / AWS Builder ID',
    setup: 'Kiro CLI 설치 후 kiro-cli login',
    link: 'https://kiro.dev/docs/cli/acp/',
    command: 'kiro-cli',
    args: ['acp'],
  }),
  acp({
    id: 'opencode',
    label: 'OpenCode',
    plan: 'OpenCode에 연결한 구독/키 (Zen, Copilot 등)',
    setup: 'npm i -g opencode-ai 후 opencode auth login',
    link: 'https://opencode.ai',
    command: 'opencode',
    args: ['acp'],
  }),
  acp({
    id: 'grok-acp',
    label: 'Grok (ACP)',
    plan: 'SuperGrok / X Premium+ 구독',
    setup: 'Grok Build CLI 설치 후 로그인',
    link: 'https://docs.x.ai/build/overview',
    command: 'grok',
    args: ['agent', 'stdio'],
  }),
  acp({
    id: 'kimi',
    label: 'Kimi Code CLI',
    plan: 'Moonshot Kimi 구독',
    setup: 'Kimi Code CLI 설치 후 로그인',
    link: 'https://github.com/MoonshotAI/kimi-code',
    command: 'kimi',
    args: ['acp'],
  }),
  acp({ id: 'amp', label: 'Amp', plan: 'Amp 계정', setup: 'amp-acp 설치', link: 'https://github.com/tao12345666333/amp-acp', command: 'amp-acp', args: [] }),
  acp({
    id: 'auggie',
    label: 'Auggie (Augment)',
    plan: 'Augment 구독',
    setup: 'npm i -g @augmentcode/auggie 후 auggie login',
    link: 'https://www.augmentcode.com/',
    command: 'auggie',
    args: ['--acp'],
  }),
  acp({
    id: 'cline',
    label: 'Cline CLI',
    plan: 'Cline 계정 / 연결한 키',
    setup: 'npm i -g cline',
    link: 'https://cline.bot/cli',
    command: 'cline',
    args: ['--acp'],
  }),
  acp({
    id: 'kilo',
    label: 'Kilo',
    plan: 'Kilo 계정',
    setup: 'Kilo CLI 설치 후 로그인',
    link: 'https://kilo.ai/docs/code-with-ai/platforms/cli',
    command: 'kilo',
    args: ['acp'],
  }),
  acp({
    id: 'junie',
    label: 'Junie (JetBrains)',
    plan: 'JetBrains AI 구독',
    setup: 'Junie CLI 설치 후 로그인',
    link: 'https://junie.jetbrains.com/docs/junie-cli-acp.html',
    command: 'junie',
    args: ['--acp', 'true'],
  }),
  acp({
    id: 'droid',
    label: 'Factory Droid',
    plan: 'Factory 구독',
    setup: 'npm i -g droid 후 로그인',
    link: 'https://factory.ai/product/cli',
    command: 'droid',
    args: ['exec', '--output-format', 'acp-daemon'],
  }),
  acp({
    id: 'qoder',
    label: 'Qoder CLI',
    plan: 'Qoder 계정',
    setup: 'npm i -g @qoder-ai/qodercli 후 로그인',
    link: 'https://qoder.com',
    command: 'qodercli',
    args: ['--acp'],
  }),
  acp({
    id: 'codebuddy',
    label: 'CodeBuddy Code',
    plan: 'Tencent CodeBuddy 계정',
    setup: 'CodeBuddy CLI 설치 후 로그인',
    link: 'https://www.codebuddy.cn/cli/',
    command: 'codebuddy',
    args: ['--acp'],
  }),
  acp({
    id: 'trae',
    label: 'TRAE CLI',
    plan: 'TRAE 계정',
    setup: 'TRAE CLI 설치 후 로그인',
    link: 'https://docs.trae.cn/cli_get-started-with-trae-cli',
    command: 'traecli',
    args: ['acp', 'serve'],
  }),
  acp({
    id: 'devin',
    label: 'Devin CLI',
    plan: 'Devin 구독',
    setup: 'Devin CLI 설치 후 로그인',
    link: 'https://cli.devin.ai/docs',
    command: 'devin',
    args: ['acp'],
  }),
  acp({
    id: 'mistral-vibe',
    label: 'Mistral Vibe',
    plan: 'Mistral 계정 / 키',
    setup: 'Mistral Vibe 설치',
    link: 'https://github.com/mistralai/mistral-vibe',
    command: 'vibe-acp',
    args: [],
  }),
  acp({
    id: 'minimax',
    label: 'MiniMax Code',
    plan: 'MiniMax 계정',
    setup: 'npm i -g @minimax-ai/code 후 로그인',
    link: 'https://agent.minimax.io',
    command: 'mcode',
    args: ['acp'],
  }),
  acp({
    id: 'goose',
    label: 'goose',
    plan: 'goose에 연결한 구독/키',
    setup: 'goose 설치 후 goose configure',
    link: 'https://block.github.io/goose/',
    command: 'goose',
    args: ['acp'],
  }),
  acp({
    id: 'hermes',
    label: 'Hermes',
    plan: 'Nous Research 계정',
    setup: 'Hermes 설치',
    link: 'https://hermes-agent.nousresearch.com/',
    command: 'hermes',
    args: ['acp'],
  }),
  acp({
    id: 'poolside',
    label: 'Poolside',
    plan: 'Poolside 계정',
    setup: 'pool CLI 설치',
    link: 'https://docs.poolside.ai/cli/pool',
    command: 'pool',
    args: ['acp'],
  }),
  acp({ id: 'stakpak', label: 'Stakpak', plan: 'Stakpak 계정', setup: 'stakpak 설치', link: 'https://stakpak.dev/', command: 'stakpak', args: ['acp'] }),

  // ── API 키 ──
  api({
    id: 'openai',
    label: 'OpenAI API',
    plan: 'API 키 (사용량 과금)',
    setup: 'platform.openai.com에서 키 발급',
    link: 'https://platform.openai.com/api-keys',
    flavor: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5-mini',
  }),
  api({
    id: 'anthropic',
    label: 'Anthropic API',
    plan: 'API 키 (사용량 과금)',
    setup: 'console.anthropic.com에서 키 발급',
    link: 'https://console.anthropic.com/',
    flavor: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-6',
  }),
  api({
    id: 'gemini-api',
    label: 'Gemini API',
    plan: 'API 키 (무료 한도 있음)',
    setup: 'aistudio.google.com에서 키 발급',
    link: 'https://aistudio.google.com/apikey',
    flavor: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-2.5-flash',
  }),
  api({
    id: 'openrouter',
    label: 'OpenRouter',
    plan: 'API 키 (여러 모델)',
    setup: 'openrouter.ai에서 키 발급',
    link: 'https://openrouter.ai/keys',
    flavor: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-5-mini',
  }),
  api({
    id: 'deepseek',
    label: 'DeepSeek',
    plan: 'API 키',
    setup: 'platform.deepseek.com에서 키 발급',
    link: 'https://platform.deepseek.com/',
    flavor: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
  }),
  api({
    id: 'upstage',
    label: 'Upstage Solar',
    plan: 'API 키 (한국어 모델)',
    setup: 'console.upstage.ai에서 키 발급',
    link: 'https://console.upstage.ai/',
    flavor: 'openai',
    baseUrl: 'https://api.upstage.ai/v1',
    defaultModel: 'solar-pro2',
  }),
  api({
    id: 'xai',
    label: 'xAI API',
    plan: 'API 키',
    setup: 'console.x.ai에서 키 발급',
    link: 'https://console.x.ai/',
    flavor: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-4',
  }),
  api({
    id: 'mistral',
    label: 'Mistral API',
    plan: 'API 키',
    setup: 'console.mistral.ai에서 키 발급',
    link: 'https://console.mistral.ai/',
    flavor: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-large-latest',
  }),
  api({
    id: 'groq',
    label: 'Groq',
    plan: 'API 키',
    setup: 'console.groq.com에서 키 발급',
    link: 'https://console.groq.com/keys',
    flavor: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
  }),
  api({
    id: 'together',
    label: 'Together AI',
    plan: 'API 키',
    setup: 'api.together.ai에서 키 발급',
    link: 'https://api.together.ai/',
    flavor: 'openai',
    baseUrl: 'https://api.together.xyz/v1',
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
  }),
  api({
    id: 'moonshot',
    label: 'Moonshot (Kimi) API',
    plan: 'API 키',
    setup: 'platform.moonshot.ai에서 키 발급',
    link: 'https://platform.moonshot.ai/',
    flavor: 'openai',
    baseUrl: 'https://api.moonshot.ai/v1',
    defaultModel: 'kimi-k2-0905-preview',
  }),
  api({
    id: 'zhipu',
    label: 'Zhipu GLM API',
    plan: 'API 키',
    setup: 'bigmodel.cn에서 키 발급',
    link: 'https://open.bigmodel.cn/',
    flavor: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4.6',
  }),
  api({
    id: 'ollama',
    label: 'Ollama (내 컴퓨터)',
    plan: '무료, 로컬 모델',
    setup: 'ollama.com에서 설치 후 ollama pull <모델>',
    link: 'https://ollama.com',
    flavor: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    needsKey: false,
    defaultModel: 'qwen3:8b',
  }),
  api({
    id: 'lmstudio',
    label: 'LM Studio (내 컴퓨터)',
    plan: '무료, 로컬 모델',
    setup: 'LM Studio에서 서버 시작',
    link: 'https://lmstudio.ai',
    flavor: 'openai',
    baseUrl: 'http://127.0.0.1:1234/v1',
    needsKey: false,
    defaultModel: 'local-model',
  }),
  api({
    id: 'custom-openai',
    label: 'OpenAI 호환 (직접 입력)',
    plan: '주소와 키를 직접 입력',
    setup: 'OpenAI Chat Completions 호환 서버 주소 입력',
    link: '',
    flavor: 'openai',
    baseUrl: '',
    needsKey: false,
    defaultModel: '',
  }),
];

export function findPreset(id: string): ProviderPreset | undefined {
  return PRESETS.find((p) => p.id === id);
}

/** cli 인자에서 {MODEL_ARGS}를 모델 인자로 바꾼다. 모델이 없으면 자리만 지운다. */
export function buildCliArgs(preset: ProviderPreset, model: string | null): string[] {
  const out: string[] = [];
  for (const a of preset.args ?? []) {
    if (a === '{MODEL_ARGS}') {
      if (model && preset.modelArgs) out.push(...preset.modelArgs(model));
    } else out.push(a);
  }
  return out;
}
