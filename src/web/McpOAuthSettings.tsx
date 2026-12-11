import { useEffect, useState } from 'react';
import { api, type McpOAuthGrant, type McpOAuthStatus } from './api';
import { CopyField } from './ui/CopyField';
import { useDialogs } from './ui/dialogs';
import { toast } from './ui/hk';
import { MUSE_REQUEST } from '../shared/integrations.js';

const date = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium' });
const dateTime = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

export function McpOAuthSettings() {
  const dialogs = useDialogs();
  const [status, setStatus] = useState<McpOAuthStatus>();
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState('');

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt reloads the OAuth status and grants on demand.
  useEffect(() => {
    let active = true;
    void api.mcpOAuth().then(
      (result) => {
        if (!active) return;
        setStatus(result);
        setLoading(false);
      },
      (err: Error) => {
        if (!active) return;
        setError(err.message);
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  function reload() {
    setError('');
    setLoading(true);
    setAttempt((current) => current + 1);
  }

  async function revoke(grant: McpOAuthGrant) {
    if (pending || loading) return;
    setPending(grant.id);
    setError('');
    try {
      const confirmed = await dialogs.confirm({
        title: 'OAuth 연결을 해제할까요?',
        body: `「${grant.name}」의 이 프로필 접근과 연결된 MCP 이벤트 구독이 종료됩니다.`,
        action: '연결 해제',
        danger: true,
      });
      if (!confirmed) return;
      await api.revokeMcpOAuth(grant.id);
      setStatus((current) => current && { ...current, grants: current.grants.filter(({ id }) => id !== grant.id) });
      toast('OAuth 연결을 해제했습니다.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPending(undefined);
    }
  }

  return (
    <section className="hk-stack" aria-labelledby="s-mcp-oauth" aria-busy={loading}>
      <h4 className="hk-label" id="s-mcp-oauth">
        OAuth 연결 관리
      </h4>
      {status?.issuer ? (
        <>
          <CopyField label="OAuth 서버 주소" value={new URL('/mcp', status.issuer).href} action="주소 복사" copied="OAuth 서버 주소를 복사했습니다." />
          <ol className="hk-text-ui hk-text-muted dym-connection-steps">
            <li>OpenAI dots에서는 ChatGPT 맞춤 MCP 앱에, Meta Muse에서는 맞춤 커넥터에 서버 주소를 등록합니다.</li>
            <li>OAuth 인증을 선택하고 등용문 승인 화면에서 프로필을 확인한 뒤 승인합니다.</li>
            <li>Meta Muse는 알림을 받지 못합니다. 연결한 뒤 Muse에게 이렇게 말하세요: 「{MUSE_REQUEST}」</li>
          </ol>
          <p className="hk-text-ui hk-text-muted">클라이언트가 내부 서버 주소에 접속할 수 있어야 합니다.</p>
          {status.grants.length > 0 ? (
            <ul className="hk-list" aria-label="승인된 OAuth 연결">
              {status.grants.map((grant) => (
                <li className="hk-list__item" key={grant.id}>
                  <div className="hk-list__main">
                    <span className="hk-list__title dym-connection-wrap">{grant.name}</span>
                    <span className="hk-list__meta">
                      승인일 <time dateTime={grant.createdAt}>{date.format(new Date(grant.createdAt))}</time>
                      {grant.lastPoll && (
                        <>
                          {' · 정기 확인 '}
                          <time dateTime={grant.lastPoll}>{dateTime.format(new Date(grant.lastPoll))}</time>
                        </>
                      )}
                    </span>
                  </div>
                  <button
                    className="hk-btn hk-btn--sm hk-btn--ghost"
                    type="button"
                    aria-label={`${grant.name} OAuth 연결 해제`}
                    disabled={Boolean(pending) || loading}
                    onClick={() => void revoke(grant)}
                  >
                    연결 해제
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hk-text-ui hk-text-muted">이 프로필에 승인된 OAuth 연결이 없습니다.</p>
          )}
        </>
      ) : (
        status && <p className="hk-text-ui hk-text-muted">OAuth 서버 주소가 설정되지 않았습니다.</p>
      )}
      {loading && !status && <span className="hk-skeleton dym-w-70" aria-hidden="true" />}
      {error && (
        <p role="alert" className="hk-text-ui hk-text-danger">
          {error}
        </p>
      )}
      <div>
        <button className="hk-btn hk-btn--sm" type="button" disabled={Boolean(pending) || loading} onClick={reload}>
          OAuth 연결 새로고침
        </button>
      </div>
    </section>
  );
}
