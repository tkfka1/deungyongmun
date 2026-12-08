import { useEffect, useState } from 'react';
import { api } from './api';
import { useDialogs } from './ui/dialogs';
import { toast } from './ui/hk';

export function McpSettings() {
  const dialogs = useDialogs();
  const [status, setStatus] = useState<{ createdAt: string | null }>();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const url = new URL('/mcp', window.location.origin).href;

  useEffect(() => {
    void api
      .mcpKey()
      .then(setStatus)
      .catch((err: Error) => setError(err.message));
  }, []);

  async function update(revoke: boolean) {
    if (busy || !status) return;
    setBusy(true);
    setError('');
    try {
      if (status.createdAt) {
        const action = revoke ? '연결 키 폐기' : '연결 키 재발급';
        const confirmed = await dialogs.confirm({
          title: revoke ? '연결 키를 폐기할까요?' : '연결 키를 재발급할까요?',
          body: '이 키를 사용하는 에이전트의 연결이 끊깁니다.',
          action,
          danger: revoke,
        });
        if (!confirmed) return;
      }
      if (revoke) {
        await api.revokeMcpKey();
        setStatus({ createdAt: null });
        setKey('');
        toast('MCP 연결 키를 폐기했습니다.');
      } else {
        const issued = await api.issueMcpKey();
        setStatus({ createdAt: issued.createdAt });
        setKey(issued.key);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast(`${label}를 복사했습니다.`);
    } catch {
      setError('복사할 값을 선택해 직접 복사해 주세요.');
    }
  };

  return (
    <section className="hk-panel hk-stack dym-settings__mcp" aria-labelledby="s-mcp">
      <h2 className="hk-panel__title" id="s-mcp">
        MCP 연결
      </h2>
      <p className="hk-text-ui hk-text-muted">내부망의 에이전트가 이 프로필의 경력 기록, 이력서, 공고를 읽을 수 있습니다.</p>
      <div className="hk-field">
        <label htmlFor="mcp-url">서버 주소</label>
        <div className="hk-cluster">
          <input id="mcp-url" className="hk-input" type="url" value={url} readOnly />
          <button className="hk-btn" type="button" onClick={() => void copy(url, '서버 주소')}>
            주소 복사
          </button>
        </div>
      </div>
      <p className="hk-text-ui">클라이언트에서 Streamable HTTP를 선택하고 연결 키를 Bearer 인증으로 등록하세요.</p>
      <div className="hk-cluster">
        <button className="hk-btn" type="button" disabled={!status || busy} onClick={() => void update(false)}>
          {status?.createdAt ? '연결 키 재발급' : '연결 키 발급'}
        </button>
        {status?.createdAt && (
          <button className="hk-btn hk-btn--ghost" type="button" disabled={busy} onClick={() => void update(true)}>
            연결 키 폐기
          </button>
        )}
      </div>
      {key && (
        <div className="hk-field">
          <label htmlFor="mcp-key">연결 키</label>
          <div className="hk-cluster">
            <input id="mcp-key" className="hk-input" value={key} readOnly autoComplete="off" />
            <button className="hk-btn" type="button" onClick={() => void copy(key, '연결 키')}>
              키 복사
            </button>
          </div>
          <p className="hk-text-ui hk-text-muted">키는 이 화면에서 한 번만 확인할 수 있습니다.</p>
        </div>
      )}
      {error && (
        <p role="alert" className="hk-text-ui">
          {error}
        </p>
      )}
    </section>
  );
}
