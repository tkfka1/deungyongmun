import { useState } from 'react';
import { aiApi, type ProviderView } from './aiApi';
import type { ServerInfo } from './api';

const GROUPS: { kind: ProviderView['kind']; title: string; note: string }[] = [
  { kind: 'cli', title: '구독 CLI', note: '이 컴퓨터에 설치하고 로그인한 공식 CLI를 실행합니다. 각자의 구독 사용량에 포함됩니다.' },
  { kind: 'acp', title: '구독 CLI (ACP)', note: 'Agent Client Protocol을 지원하는 CLI입니다. 설치하고 로그인해 두면 켤 수 있습니다.' },
  { kind: 'api', title: 'API 키', note: 'API 키로 직접 호출합니다. 키는 이 컴퓨터의 데이터 폴더에만 저장됩니다.' },
];

function ProviderRow({ p, onChange }: { p: ProviderView; onChange: () => void }) {
  const [model, setModel] = useState(p.model ?? '');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(p.baseUrl ?? '');
  const [status, setStatus] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const usable = p.kind === 'api' || p.installed;

  const save = async (patch: Parameters<typeof aiApi.saveProvider>[1]) => {
    try {
      await aiApi.saveProvider(p.id, patch);
      setStatus('저장됨');
      onChange();
    } catch (e) {
      setStatus((e as Error).message);
    }
  };

  const test = async () => {
    setTesting(true);
    setStatus('확인 중…');
    await aiApi.saveProvider(p.id, { enabled: true, model, baseUrl, ...(apiKey ? { apiKey } : {}) }).catch(() => {});
    const r = await aiApi.test(p.id).catch((e: Error) => ({ ok: false, error: e.message, seconds: 0 }));
    setStatus(r.ok ? `연결됨 (${r.seconds.toFixed(1)}초)` : `실패: ${r.error}`);
    setTesting(false);
    onChange();
  };

  return (
    <div className={`provider${p.enabled ? ' on' : ''}${usable ? '' : ' unavailable'}`}>
      <div className="provider-head">
        <label>
          <input type="checkbox" checked={p.enabled} disabled={!usable} onChange={(e) => save({ enabled: e.target.checked })} />
          <b>{p.label}</b>
        </label>
        {p.kind !== 'api' && <span className={`badge ${p.installed ? 'ok' : ''}`}>{p.installed ? '설치됨' : '설치 안 됨'}</span>}
        {p.isDefault && <span className="badge ok">기본</span>}
        <span className="spacer" />
        {p.enabled && !p.isDefault && (
          <button className="btn" onClick={() => aiApi.setDefault(p.id).then(onChange)}>
            기본으로
          </button>
        )}
        {usable && (
          <button className="btn" onClick={test} disabled={testing}>
            연결 테스트
          </button>
        )}
      </div>
      <div className="provider-meta">
        {p.plan}
        {p.link && (
          <>
            {' · '}
            <a href={p.link} target="_blank" rel="noopener noreferrer">
              안내
            </a>
          </>
        )}
      </div>
      {!usable && <div className="provider-meta">설치: {p.setup}</div>}
      {p.caution && <div className="provider-caution">⚠ {p.caution}</div>}
      {usable && (
        <div className="provider-fields">
          <input placeholder={`모델 (비우면 ${p.defaultModel ?? '기본값'})`} value={model} onChange={(e) => setModel(e.target.value)} onBlur={() => model !== (p.model ?? '') && save({ model })} />
          {p.kind === 'api' && (
            <>
              {(p.id === 'custom-openai' || p.id === 'ollama' || p.id === 'lmstudio') && (
                <input placeholder="서버 주소 (https://…/v1)" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} onBlur={() => baseUrl !== (p.baseUrl ?? '') && save({ baseUrl })} />
              )}
              <input
                type="password"
                autoComplete="off"
                placeholder={p.hasKey ? '저장된 키 있음 (바꾸려면 입력)' : p.needsKey ? 'API 키' : 'API 키 (필요 없으면 비움)'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                onBlur={() => apiKey && save({ apiKey }).then(() => setApiKey(''))}
              />
            </>
          )}
        </div>
      )}
      {status && <div className={`provider-status${status.startsWith('실패') ? ' err' : ''}`}>{status}</div>}
    </div>
  );
}

export function Settings({ info, providers, onChange }: { info: ServerInfo | null; providers: ProviderView[]; onChange: () => void }) {
  const [showAll, setShowAll] = useState(false);
  return (
    <div className="settings">
      <h2>설정</h2>
      {info && (
        <dl>
          <dt>버전</dt>
          <dd>{info.version}</dd>
          <dt>접속 주소</dt>
          <dd>{info.host}</dd>
          <dt>인증</dt>
          <dd>{info.auth ? '접속 토큰 사용' : '없음 (이 컴퓨터에서만 접속 가능)'}</dd>
          <dt>데이터 위치</dt>
          <dd>
            <code>{info.dataDir}</code>
          </dd>
        </dl>
      )}
      <h2 className="mt">AI 연결</h2>
      <p className="muted">
        이력서와 공고 내용이 선택한 제공자로 전송됩니다. CLI 제공자는 빈 임시 폴더에서 도구를 끈 채 실행되며, 파일 읽기·쓰기와 명령 실행 요청은 모두 거절합니다.
      </p>
      <label className="muted small">
        <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> 설치되지 않은 CLI도 모두 보기
      </label>
      {GROUPS.map((g) => {
        const rows = providers.filter((p) => p.kind === g.kind && (showAll || g.kind === 'api' || p.installed || p.enabled));
        if (!rows.length) return null;
        return (
          <section key={g.kind} className="provider-group">
            <h3>{g.title}</h3>
            <p className="muted small">{g.note}</p>
            {rows.map((p) => (
              <ProviderRow key={p.id} p={p} onChange={onChange} />
            ))}
          </section>
        );
      })}
    </div>
  );
}
