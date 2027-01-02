import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type McpOAuthStatus } from './api';
import { firstRequest, latestMuseGrant, museUrl } from './muse';
import { initial, profilesApi, type MuseEnrollment, type Profile } from './profilesApi';
import { CopyField } from './ui/CopyField';
import { Icon } from './ui/Icon';

interface Props {
  profile: Profile | MuseEnrollment;
  onExit: (destination: 'home' | 'profile') => Promise<void>;
}

function staleEnrollment(error: unknown) {
  const status = (error as { status?: number })?.status;
  return status === 409 || status === 410;
}

/** 승인을 기다리는 동안에는 프로필 선택 쿠키가 없어도 가입 API만 사용할 수 있다. */
export function MuseSetup({ profile, onExit }: Props) {
  const [status, setStatus] = useState<McpOAuthStatus>();
  const [error, setError] = useState('');
  const [exitError, setExitError] = useState('');
  const [checking, setChecking] = useState(true);
  const [checked, setChecked] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const enrolling = 'copy' in profile;
  const grant = !enrolling && status ? latestMuseGrant(status.grants) : undefined;
  const issuer = enrolling ? profile.issuer : status?.issuer;
  const url = issuer && new URL('/mcp', issuer).href;
  const title = grant ? 'Muse 연결 완료' : 'Muse 연결';

  const check = useCallback(
    async (manual = false) => {
      // 포커스, 탭 전환과 주기 확인이 겹쳐도 생성 요청은 한 번만 보낸다.
      if (enrolling && controller.current) return;
      controller.current?.abort();
      const request = new AbortController();
      controller.current = request;
      if (!enrolling || manual) setChecking(true);
      try {
        if (enrolling) {
          const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
          const result = await profilesApi.finishEnrollment(profile.id, signal).catch((err) => {
            if (staleEnrollment(err)) return null;
            throw err;
          });
          if (request.signal.aborted) return;
          if (!result || result.connected) return await onExit('home');
          setError('');
          if (manual) setChecked(true);
          return;
        }
        const next = await api.mcpOAuth(profile.id, request.signal);
        if (request.signal.aborted) return;
        setError('');
        setStatus(next);
        if (manual) setChecked(true);
      } catch (err) {
        if (!request.signal.aborted) {
          setStatus(undefined);
          setError((err as Error).message);
        }
      } finally {
        if (controller.current === request) controller.current = null;
        if (!request.signal.aborted) setChecking(false);
      }
    },
    [enrolling, profile.id, onExit],
  );

  useEffect(() => {
    document.title = `${title} · 登龍門`;
  }, [title]);

  useEffect(() => {
    if (leaving) return;
    const refresh = () => {
      if (!document.hidden) void check();
    };
    const timer = enrolling ? window.setInterval(refresh, 3000) : undefined;
    const initial = window.setTimeout(refresh, 0);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
      controller.current?.abort();
      controller.current = null;
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [check, leaving, enrolling]);

  async function leave(destination: 'home' | 'profile' | 'switch') {
    if (leaving) return;
    setExitError('');
    setLeaving(true);
    try {
      if (enrolling) {
        await profilesApi.cancelEnrollment(profile.id).catch((err) => {
          if (!staleEnrollment(err)) throw err;
        });
      } else if (destination === 'switch') await profilesApi.leave();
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
          {enrolling ? (
            '만들기 취소'
          ) : (
            <>
              <Icon name="users" small /> 프로필 변경
            </>
          )}
        </button>
      </div>
      <div className="dym-muse-setup__body">
        <h1 aria-live="polite">{title}</h1>
        <div className="dym-muse-setup__identity">
          <span aria-hidden="true" className={`dym-face-sm dym-face--${profile.color}`}>
            {initial(profile.name)}
          </span>
          <strong>{profile.name}</strong>
          {enrolling && profile.copy && <span>복사본</span>}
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
            <p>Muse에 이 주소로 OAuth 커넥터를 추가하세요. 저장하려면 읽기와 쓰기 권한을 요청하세요.</p>
            <CopyField label="MCP 서버 주소" value={url} action="주소 복사" copied="MCP 서버 주소를 복사했습니다." />
            {enrolling && (
              <p className="hk-text-ui hk-text-muted">
                Muse에서 다시 로그인하면 <strong>{profile.name}</strong>의 ‘이어서 연결’을 누르세요. 15분 안에 승인하고 이 화면으로 돌아오세요.
              </p>
            )}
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
        {checked && !grant && url && !error && (
          <p role="status" className="hk-text-ui">
            아직 연결되지 않았습니다.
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
          {!enrolling && (
            <button type="button" className="hk-btn hk-btn--ghost" disabled={leaving} onClick={() => void leave('home')}>
              공고 보기
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
