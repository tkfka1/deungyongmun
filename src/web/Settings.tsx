import { useId, useRef, useState } from 'react';
import { agentMode } from './agentMode';
import { aiApi, type ProviderView } from './aiApi';
import type { ServerInfo } from './api';
import { McpSettings } from './McpSettings';
import { PasswordSettings } from './PasswordSettings';
import type { Profile } from './profilesApi';
import { toast } from './ui/hk';
import { Icon } from './ui/Icon';
import { WebhookSettings } from './WebhookSettings';
import './agent-settings.css';

const GROUPS: { kind: ProviderView['kind']; title: string; note: string }[] = [
  { kind: 'cli', title: '구독 CLI', note: '이 컴퓨터에 설치하고 로그인한 공식 CLI를 실행합니다. 각자의 구독 사용량에 포함됩니다.' },
  { kind: 'acp', title: '구독 CLI (ACP)', note: 'Agent Client Protocol을 지원하는 CLI입니다. 설치하고 로그인해 두면 켤 수 있습니다.' },
  { kind: 'api', title: 'API 키', note: 'API 키로 직접 호출합니다. 키는 이 컴퓨터의 데이터 폴더에만 저장되고 화면으로 다시 보내지 않습니다.' },
];

type Status = { tone: 'ok' | 'err' | 'busy'; text: string } | null;

function ProviderRow({ p, onChange }: { p: ProviderView; onChange: () => void }) {
  const id = useId();
  const [model, setModel] = useState(p.model ?? '');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(p.baseUrl ?? '');
  const [status, setStatus] = useState<Status>(null);
  const [expanded, setExpanded] = useState(false);
  const [testing, setTesting] = useState(false);
  const keyRef = useRef<HTMLInputElement>(null);
  const usable = p.kind === 'api' || !!p.installed;
  const needsKeyFirst = p.kind === 'api' && p.needsKey && !p.hasKey;
  const open = usable && expanded;
  const custom = p.id === 'custom-openai' || p.id === 'ollama' || p.id === 'lmstudio';

  const save = async (patch: Parameters<typeof aiApi.saveProvider>[1], done?: string) => {
    try {
      await aiApi.saveProvider(p.id, patch);
      if (done) toast(done);
      onChange();
    } catch (e) {
      setStatus({ tone: 'err', text: (e as Error).message });
    }
  };

  const toggle = (on: boolean) => {
    if (on && needsKeyFirst) {
      setExpanded(true);
      setStatus({ tone: 'busy', text: 'API 키를 입력하고 「연결 테스트」를 누르면 켜집니다.' });
      requestAnimationFrame(() => keyRef.current?.focus());
      return;
    }
    if (!on) setExpanded(false);
    void save({ enabled: on }, on ? `${p.label}을(를) 켰습니다.` : `${p.label}을(를) 껐습니다.`);
  };

  const test = async () => {
    if (testing) return;
    setTesting(true);
    setStatus({ tone: 'busy', text: '연결을 확인하고 있습니다.' });
    try {
      await aiApi.saveProvider(p.id, { enabled: true, model, baseUrl, ...(apiKey ? { apiKey } : {}) });
      if (apiKey) setApiKey('');
      const r = await aiApi.test(p.id);
      setStatus(r.ok ? { tone: 'ok', text: `연결했습니다. (${r.seconds.toFixed(1)}초)` } : { tone: 'err', text: `연결하지 못했습니다. ${r.error ?? ''}` });
    } catch (err) {
      setStatus({ tone: 'err', text: (err as Error).message });
    } finally {
      setTesting(false);
      onChange();
    }
  };

  return (
    <div className="dym-provider">
      <div className="dym-provider__row">
        <label className="hk-switch hk-switch--row">
          <input type="checkbox" role="switch" checked={p.enabled} disabled={!usable} onChange={(e) => toggle(e.target.checked)} />
          <span>
            <span className="dym-provider__name">
              {p.label}
              {p.kind !== 'api' && <span className={`hk-badge${p.installed ? ' hk-badge--success' : ''}`}>{p.installed ? '설치됨' : '설치 안 됨'}</span>}
              {p.isDefault && <span className="hk-badge hk-badge--accent">기본</span>}
            </span>
            <span className="hk-row-desc">
              {p.plan}
              {!usable && ` · 설치: ${p.setup}`}
            </span>
          </span>
        </label>
        {usable && (
          <button
            className="hk-btn hk-btn--sm hk-btn--icon"
            type="button"
            aria-label={`${p.label} 연결 설정`}
            aria-expanded={open}
            onClick={() => setExpanded(!open)}
          >
            <Icon name={open ? 'chevron-up' : 'chevron-down'} small />
          </button>
        )}
      </div>
      {p.caution && (
        <p className="hk-text-ui hk-text-warning dym-provider__note">
          <Icon name="alert" small /> {p.caution}
        </p>
      )}
      {open && (
        <div className="hk-stack dym-provider__body">
          <div className="dym-two">
            <div className="hk-field">
              <label className="hk-label" htmlFor={`${id}-model`}>
                모델 <span className="hk-label__optional">(선택)</span>
              </label>
              <input
                className="hk-input"
                id={`${id}-model`}
                value={model}
                placeholder={p.defaultModel ?? '기본값'}
                onChange={(e) => setModel(e.target.value)}
                onBlur={() => model !== (p.model ?? '') && void save({ model }, '모델을 저장했습니다.')}
              />
            </div>
            {p.kind === 'api' && (
              <div className="hk-field">
                <label className="hk-label" htmlFor={`${id}-key`}>
                  API 키 {!p.needsKey && <span className="hk-label__optional">(선택)</span>}
                </label>
                <input
                  ref={keyRef}
                  className="hk-input"
                  id={`${id}-key`}
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  placeholder={p.hasKey ? '저장된 키 있음' : ''}
                  aria-describedby={`${id}-key-help`}
                  onChange={(e) => setApiKey(e.target.value)}
                  onBlur={() => apiKey && p.enabled && void save({ apiKey }, 'API 키를 저장했습니다.').then(() => setApiKey(''))}
                />
                <p className="hk-help" id={`${id}-key-help`}>
                  {p.hasKey ? '바꾸려면 새 키를 입력합니다.' : '이 컴퓨터에만 저장합니다.'}
                </p>
              </div>
            )}
          </div>
          {p.kind === 'api' && custom && (
            <div className="hk-field">
              <label className="hk-label" htmlFor={`${id}-url`}>
                서버 주소
              </label>
              <input
                className="hk-input"
                id={`${id}-url`}
                value={baseUrl}
                placeholder="https://…/v1"
                onChange={(e) => setBaseUrl(e.target.value)}
                onBlur={() => baseUrl !== (p.baseUrl ?? '') && void save({ baseUrl }, '서버 주소를 저장했습니다.')}
              />
            </div>
          )}
          <div className="hk-cluster">
            <button className="hk-btn hk-btn--sm" type="button" onClick={() => void test()} aria-busy={testing || undefined}>
              연결 테스트
            </button>
            {p.enabled && !p.isDefault && (
              <button className="hk-btn hk-btn--sm hk-btn--ghost" type="button" onClick={() => void aiApi.setDefault(p.id).then(onChange)}>
                기본으로 쓰기
              </button>
            )}
            {p.link && (
              <a className="hk-btn hk-btn--sm hk-btn--ghost" href={p.link} target="_blank" rel="noopener noreferrer">
                <Icon name="external" small />
                안내
              </a>
            )}
          </div>
        </div>
      )}
      {status && (
        <p
          className={`hk-text-ui ${status.tone === 'err' ? 'hk-text-danger' : status.tone === 'ok' ? 'hk-text-success' : 'hk-text-muted'} dym-provider__note`}
          role={status.tone === 'err' ? 'alert' : 'status'}
        >
          {status.text}
        </p>
      )}
    </div>
  );
}

export function Settings({
  profile,
  info,
  providers,
  onChange,
  onRestartOnboarding,
  onManageProfiles,
}: {
  profile: Profile;
  info: ServerInfo | null;
  providers: ProviderView[];
  onChange: () => void;
  onRestartOnboarding: () => Promise<void>;
  onManageProfiles: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const hiddenCount = providers.filter((p) => p.kind !== 'api' && !p.installed && !p.enabled).length;
  return (
    <main id="main" className="dym-page dym-settings-page">
      <div className="hk-page-header">
        <div className="hk-page-header__text">
          <h1>설정</h1>
        </div>
      </div>

      <div className={agentMode ? 'dym-settings dym-settings--agent' : 'dym-settings'}>
        {agentMode && <McpSettings profile={profile} />}
        <section className="hk-panel dym-settings__account" aria-labelledby="s-account">
          <h2 className="hk-panel__title" id="s-account">
            계정 및 프로필
          </h2>
          <div className="hk-cluster">
            {info?.auth && <PasswordSettings />}
            <button className="hk-btn" type="button" onClick={onManageProfiles}>
              <Icon name="users" small />
              프로필 관리
            </button>
            <button className="hk-btn hk-btn--ghost" type="button" onClick={() => void onRestartOnboarding()}>
              처음 설정 다시 하기
            </button>
          </div>
        </section>

        {!agentMode && <McpSettings profile={profile} />}
        <WebhookSettings />

        {!agentMode && (
          <section className="hk-stack dym-settings__ai" aria-labelledby="s-ai">
            <div className="hk-panel">
              <h2 className="hk-panel__title" id="s-ai">
                AI 연결
              </h2>
              <p className="hk-text-ui hk-text-muted">CLI는 도구를 끈 채 빈 폴더에서 실행합니다.</p>
              {hiddenCount > 0 && (
                <label className="hk-switch hk-switch--row">
                  <input type="checkbox" role="switch" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
                  <span>
                    설치되지 않은 CLI도 보기<span className="hk-row-desc">설치 방법과 함께 {hiddenCount}개를 더 보여 줍니다.</span>
                  </span>
                </label>
              )}
            </div>

            {GROUPS.map((g) => {
              const rows = providers.filter((p) => p.kind === g.kind && (showAll || g.kind === 'api' || p.installed || p.enabled));
              if (!rows.length) return null;
              return (
                <section key={g.kind} className="hk-panel" aria-labelledby={`s-${g.kind}`}>
                  <h3 className="hk-panel__title" id={`s-${g.kind}`}>
                    {g.title}
                  </h3>
                  <p className="hk-text-ui hk-text-muted">{g.note}</p>
                  <div className="hk-stack hk-gap-0">
                    {rows.map((p) => (
                      <ProviderRow key={p.id} p={p} onChange={onChange} />
                    ))}
                  </div>
                </section>
              );
            })}
          </section>
        )}

        {info && (
          <section className="hk-panel dym-settings__info" aria-labelledby="s-info">
            <h2 className="hk-panel__title" id="s-info">
              이 컴퓨터
            </h2>
            <ul className="hk-list">
              <li className="hk-list__item">
                <div className="hk-list__main">
                  <span className="hk-list__meta">버전</span>
                  <span className="hk-list__title">{info.version}</span>
                </div>
              </li>
              <li className="hk-list__item">
                <div className="hk-list__main">
                  <span className="hk-list__meta">접속 주소</span>
                  <span className="hk-list__title">{info.host}</span>
                </div>
              </li>
              <li className="hk-list__item">
                <div className="hk-list__main">
                  <span className="hk-list__meta">인증</span>
                  <span className="hk-list__title">{info.auth ? '아이디·비밀번호' : '없음 (이 컴퓨터에서만 접속할 수 있습니다)'}</span>
                </div>
              </li>
              <li className="hk-list__item">
                <div className="hk-list__main">
                  <span className="hk-list__meta">데이터 위치</span>
                  <code className="hk-list__title dym-code">{info.dataDir}</code>
                </div>
              </li>
            </ul>
          </section>
        )}
      </div>
    </main>
  );
}
