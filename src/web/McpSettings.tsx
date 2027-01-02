import { useEffect, useState } from 'react';
import type { McpKeySummary } from '../shared/integrations.js';
import { agentMode } from './agentMode';
import { api } from './api';
import { McpOAuthSettings } from './McpOAuthSettings';
import type { Profile } from './profilesApi';
import { CopyField } from './ui/CopyField';
import { useDialogs } from './ui/dialogs';
import { toast } from './ui/hk';

const clients = { muse: 'Meta Muse', codex: 'Codex', custom: '직접 만든 봇', oauth: '기타 OAuth' } as const;
type Client = keyof typeof clients;

export function McpSettings({ profile }: { profile: Profile }) {
  const dialogs = useDialogs();
  const [keys, setKeys] = useState<McpKeySummary[]>();
  const [issued, setIssued] = useState<(McpKeySummary & { key: string }) | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [client, setClient] = useState<Client>(agentMode ? 'muse' : 'codex');
  const [write, setWrite] = useState(false);
  const oauthClient = client === 'muse' || client === 'oauth';
  const [url, setUrl] = useState<string>();
  const codexCommand = `codex mcp add deungyongmun --url ${url} --bearer-token-env-var DYM_MCP_TOKEN`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: loadAttempt starts a new request after a load failure.
  useEffect(() => {
    if (oauthClient) return;
    let active = true;
    setError('');
    setKeys(undefined);
    setUrl(undefined);
    void Promise.all([api.mcpKeys(profile.id), api.mcpOAuth(profile.id)]).then(
      ([items, oauth]) => {
        if (!active) return;
        setKeys(items);
        setUrl(oauth.mcpUrl ?? new URL('/mcp', window.location.origin).href);
      },
      (err: Error) => {
        if (active) setError(err.message);
      },
    );
    return () => {
      active = false;
    };
  }, [loadAttempt, profile.id, oauthClient]);

  async function issue() {
    if (busy || !name?.trim()) return;
    setBusy(true);
    setError('');
    try {
      const { key, ...item } = await api.issueMcpKey(profile.id, name.trim(), write);
      setKeys((current) => [...(current ?? []), item]);
      setIssued({ ...item, key });
      setName(null);
      setWrite(false);
      toast('MCP 연결 키를 발급했습니다.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(item: McpKeySummary) {
    if (busy) return;
    const confirmed = await dialogs.confirm({
      title: '연결 키를 폐기할까요?',
      body: `「${item.name}」 키를 사용하는 클라이언트의 연결이 끊깁니다.`,
      action: '연결 키 폐기',
      danger: true,
    });
    if (!confirmed) return;
    setBusy(true);
    setError('');
    try {
      await api.revokeMcpKey(profile.id, item.id);
      setKeys((current) => current?.filter((key) => key.id !== item.id));
      setIssued((current) => (current?.id === item.id ? null : current));
      toast('MCP 연결 키를 폐기했습니다.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="hk-panel hk-stack dym-settings__mcp" aria-labelledby="s-mcp">
      <h2 className="hk-panel__title" id="s-mcp">
        MCP 연결
      </h2>
      <p className="hk-text-ui">
        연결하면 에이전트가 <strong>「{profile.name}」</strong> 프로필의 공고, 이력서, 포트폴리오, 지원 기록, 모의면접 답변과 평가, 알림을 읽을 수 있습니다.
        프로필마다 따로 연결합니다.
      </p>
      <div className="hk-stack dym-connection-guide">
        <h3 className="hk-label">연결할 에이전트</h3>
        <div className="hk-chips" role="group" aria-label="연결할 클라이언트">
          {(Object.keys(clients) as Client[]).map((id) => (
            <button
              key={id}
              className="hk-chip"
              type="button"
              disabled={busy}
              aria-pressed={client === id}
              onClick={() => {
                if (client === id) return;
                setName(null);
                setWrite(false);
                setIssued(null);
                setClient(id);
              }}
            >
              {clients[id]}
            </button>
          ))}
        </div>
        {!oauthClient && url && <CopyField label="서버 주소" value={url} action="주소 복사" copied="서버 주소를 복사했습니다." />}
        {client === 'codex' ? (
          <>
            <p className="hk-text-ui hk-text-muted">
              아래에서 클라이언트 키를 발급하고 Codex를 실행할 터미널의 <code>DYM_MCP_TOKEN</code> 환경 변수에 설정하세요.
            </p>
            {url && <CopyField label="Codex 등록 명령" value={codexCommand} action="명령 복사" copied="Codex 등록 명령을 복사했습니다." multiline />}
          </>
        ) : oauthClient ? (
          <McpOAuthSettings profile={profile} muse={client === 'muse'} />
        ) : (
          <p className="hk-text-ui hk-text-muted">
            봇의 원격 MCP 설정에 서버 주소를 넣고 Streamable HTTP를 선택하세요. 연결 키는 <code>Authorization: Bearer &lt;연결 키&gt;</code> 헤더에 넣습니다.
          </p>
        )}
      </div>
      {!oauthClient && (
        <>
          {keys?.length ? (
            <ul className="hk-list" aria-label="연결 키 목록">
              {keys.map((item) => (
                <li className="hk-list__item" key={item.id}>
                  <div className="hk-list__main">
                    <span className="hk-list__title dym-connection-wrap">{item.name}</span>
                    <span className="hk-list__meta">
                      {item.write ? '읽기 및 수정' : '읽기 전용'} · 발급일{' '}
                      <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleDateString('ko-KR')}</time>
                      {item.lastPoll && (
                        <>
                          {' · 정기 확인 '}
                          <time dateTime={item.lastPoll}>{new Date(item.lastPoll).toLocaleString('ko-KR')}</time>
                        </>
                      )}
                    </span>
                  </div>
                  <button
                    className="hk-btn hk-btn--sm hk-btn--ghost"
                    type="button"
                    aria-label={`${item.name} 연결 키 폐기`}
                    disabled={busy}
                    onClick={() => void revoke(item)}
                  >
                    폐기
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            keys && <p className="hk-text-ui hk-text-muted">등록된 클라이언트가 없습니다.</p>
          )}
          {!keys && !error && <span className="hk-skeleton dym-w-70" aria-hidden="true" />}
          {!keys && error && (
            <div>
              <button className="hk-btn hk-btn--sm" type="button" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>
                다시 시도
              </button>
            </div>
          )}
          {issued && (
            <div className="hk-stack">
              <CopyField key={issued.id} label="연결 키" value={issued.key} action="키 복사" copied="연결 키를 복사했습니다." />
              <p className="hk-text-ui hk-text-muted">
                「{issued.name}」 · {issued.write ? '읽기 및 수정' : '읽기 전용'} · 키는 이 화면에서 한 번만 표시됩니다. 채팅에 붙여 넣지 마세요.
              </p>
              <div>
                <button className="hk-btn hk-btn--sm" type="button" onClick={() => setIssued(null)}>
                  완료
                </button>
              </div>
            </div>
          )}
          {keys &&
            !issued &&
            (name === null ? (
              <div>
                <button
                  className="hk-btn hk-btn--sm"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setError('');
                    setName('');
                  }}
                >
                  연결 키 발급
                </button>
              </div>
            ) : (
              <form
                className="hk-stack"
                onSubmit={(event) => {
                  event.preventDefault();
                  void issue();
                }}
              >
                <div className="hk-field">
                  <label className="hk-label" htmlFor="mcp-client-name">
                    클라이언트 이름
                  </label>
                  <input
                    id="mcp-client-name"
                    className="hk-input"
                    maxLength={60}
                    value={name}
                    required
                    disabled={busy}
                    placeholder="예: Codex"
                    autoFocus
                    onChange={(event) => setName(event.target.value)}
                  />
                </div>
                <label className="hk-check hk-check--row">
                  <input type="checkbox" checked={write} disabled={busy} onChange={(event) => setWrite(event.target.checked)} />
                  <span>
                    수정 권한 허용
                    <span className="hk-row-desc">
                      공고·분석·문서·포트폴리오를 추가하거나 수정하고 모의면접 결과를 저장합니다. 메모 조회와 편집, 웹훅 관리도 가능합니다.
                    </span>
                  </span>
                </label>
                <div className="hk-cluster">
                  <button className="hk-btn hk-btn--primary hk-btn--sm" type="submit" disabled={!name.trim() || busy}>
                    발급
                  </button>
                  <button
                    className="hk-btn hk-btn--ghost hk-btn--sm"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setName(null);
                      setWrite(false);
                      setError('');
                    }}
                  >
                    취소
                  </button>
                </div>
              </form>
            ))}
          {error && (
            <p role="alert" className="hk-text-ui hk-text-danger">
              {error}
            </p>
          )}
        </>
      )}
    </section>
  );
}
