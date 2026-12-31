import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type McpOAuthStatus } from './api';
import { firstRequest, museUrl } from './muse';
import { initial, profilesApi, type Profile } from './profilesApi';
import { CopyField } from './ui/CopyField';
import { Icon } from './ui/Icon';

interface Props {
  profile: Profile;
  onExit: (destination: 'home' | 'profile') => Promise<void>;
}

/** 새 프로필의 첫 화면. 승인과 토큰 교환은 Muse에서 시작한 OAuth 흐름이 처리한다. */
export function MuseSetup({ profile, onExit }: Props) {
  const [status, setStatus] = useState<McpOAuthStatus>();
  const [error, setError] = useState('');
  const [exitError, setExitError] = useState('');
  const [checking, setChecking] = useState(true);
  const [checked, setChecked] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const grant = status?.grants.filter((item) => item.muse).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const url = status?.issuer && new URL('/mcp', status.issuer).href;
  const title = grant ? 'Muse 연결 완료' : 'Muse 연결';

  const check = useCallback(
    async (manual = false) => {
      controller.current?.abort();
      const request = new AbortController();
      controller.current = request;
      setChecking(true);
      setError('');
      try {
        const next = await api.mcpOAuth(profile.id, request.signal);
        if (request.signal.aborted) return;
        setStatus(next);
        if (manual) setChecked(true);
      } catch (err) {
        if (!request.signal.aborted) {
          setStatus(undefined);
          setError((err as Error).message);
        }
      } finally {
        if (!request.signal.aborted) setChecking(false);
      }
    },
    [profile.id],
  );

  useEffect(() => {
    document.title = `${title} · 登龍門`;
  }, [title]);

  useEffect(() => {
    if (leaving) return;
    const refresh = () => {
      if (!document.hidden) void check();
    };
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.current?.abort();
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [check, leaving]);

  async function leave(destination: 'home' | 'profile' | 'switch') {
    if (leaving) return;
    setExitError('');
    setLeaving(true);
    try {
      if (destination === 'switch') await profilesApi.leave();
      else await api.finishMuseSetup(profile.id);
      await onExit(destination === 'profile' ? 'profile' : 'home');
    } catch (err) {
      setExitError((err as Error).message);
      setLeaving(false);
    }
  }

  return (
    <main id="main" className="dym-muse-setup">
      <div className="dym-muse-setup__bar">
        <span className="dym-logo" lang="zh-Hant">
          登龍門
        </span>
        <button type="button" className="hk-btn hk-btn--ghost" disabled={leaving} onClick={() => void leave('switch')}>
          <Icon name="users" small /> 프로필 변경
        </button>
      </div>
      <div className="dym-muse-setup__body">
        <h1 aria-live="polite">{title}</h1>
        <div className="dym-muse-setup__identity">
          <span aria-hidden="true" className={`dym-face-sm dym-face--${profile.color}`}>
            {initial(profile.name)}
          </span>
          <strong>{profile.name}</strong>
          <span>ID {profile.id}</span>
          {grant && (
            <span className="dym-muse-setup__scope">
              <Icon name="check" small /> {grant.write ? '읽기 및 수정' : '읽기 전용'}
            </span>
          )}
        </div>
        {grant ? (
          <CopyField
            multiline
            label="Muse에 붙여 넣을 첫 요청"
            action="요청 복사"
            value={firstRequest(profile, grant.write)}
            copied="첫 요청을 복사했습니다. Muse에 붙여 넣으세요."
          />
        ) : url ? (
          <>
            <p>Muse에 이 주소로 맞춤 커넥터를 추가하고 등용문에서 승인하세요.</p>
            <CopyField label="MCP 서버 주소" value={url} action="주소 복사" copied="MCP 서버 주소를 복사했습니다." />
            <p className="hk-text-ui hk-text-muted">기본 권한은 읽기 전용입니다. Muse로 경력과 공고를 저장하려면 수정을 허용하세요.</p>
          </>
        ) : status ? (
          <p>
            OAuth 서버 주소가 없습니다. 서버의 <code>DYM_MCP_ORIGIN</code>에 Muse에서 접속할 수 있는 HTTPS 주소를 설정하세요.
          </p>
        ) : checking ? (
          <p role="status">연결 상태를 확인하고 있습니다.</p>
        ) : null}
        {(exitError || error) && (
          <p role="alert" className="hk-text-danger">
            {exitError || error}
          </p>
        )}
        {checked && !grant && url && (
          <p role="status" className="hk-text-ui">
            아직 연결되지 않았습니다. 프로필 ID가 맞는지, Muse가 서버에 접속할 수 있는지 확인하세요.
          </p>
        )}
        <div className="dym-muse-setup__actions">
          {grant && (
            <button type="button" className="hk-btn hk-btn--primary" disabled={leaving} onClick={() => void leave('profile')}>
              포트폴리오 열기 <Icon name="chevron-right" small />
            </button>
          )}
          {url && (
            <a className={grant ? 'hk-btn' : 'hk-btn hk-btn--primary'} href={museUrl} target="_blank" rel="noopener noreferrer">
              Muse 열기 <Icon name="external" small />
            </a>
          )}
          {!grant && (
            <button type="button" className="hk-btn" disabled={checking || leaving} onClick={() => void check(true)}>
              <Icon name="refresh" small /> 연결 확인
            </button>
          )}
          <button type="button" className="hk-btn hk-btn--ghost" disabled={leaving} onClick={() => void leave('home')}>
            {grant ? '공고 보기' : '나중에 연결'}
          </button>
        </div>
      </div>
    </main>
  );
}
