import { useEffect, useState } from 'react';
import { api, type ServerInfo } from './api';
import { ChatPanel } from './ChatPanel';
import { JobsView } from './jobs/JobsView';
import { ProfileView } from './profile/ProfileView';
import { ResumeView, type Checked } from './ResumeView';
import { TrackerView } from './tracker/TrackerView';

type Tab = 'jobs' | 'resume' | 'tracker' | 'profile' | 'settings';

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'jobs', label: '공고', icon: '📋' },
  { id: 'resume', label: '이력서', icon: '📄' },
  { id: 'tracker', label: '지원 현황', icon: '📌' },
  { id: 'profile', label: '내 경력', icon: '🧠' },
];

function Placeholder({ title, text }: { title: string; text: string }) {
  return (
    <div className="placeholder">
      <h2>{title}</h2>
      <p>{text}</p>
    </div>
  );
}

function Settings({ info }: { info: ServerInfo | null }) {
  if (!info) return <Placeholder title="설정" text="불러오는 중…" />;
  return (
    <div className="settings">
      <h2>설정</h2>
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
      <p className="muted">AI 연결 설정은 다음 단계에서 추가됩니다.</p>
    </div>
  );
}

export function App() {
  const [tab, setTab] = useState<Tab>('resume');
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [checked, setChecked] = useState<Checked[]>([]);
  /** 공고 탭에서 고른 맞춤 대상 공고 */
  const [jobId, setJobId] = useState<string | null>(null);

  useEffect(() => {
    api.info().then(setInfo).catch(() => setInfo(null));
  }, []);

  return (
    <div className="layout">
      <nav className="nav">
        <div className="logo">
          등용문
          <span>DYM</span>
        </div>
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
            <span className="icon">{t.icon}</span>
            {t.label}
          </button>
        ))}
        <div className="spacer" />
        <button className={tab === 'settings' ? 'on' : ''} onClick={() => setTab('settings')}>
          <span className="icon">⚙️</span>설정
        </button>
      </nav>

      <main className="main">
        {tab === 'resume' && <ResumeView onCheckedChange={setChecked} jobId={jobId} onJobChange={setJobId} />}
        {tab === 'jobs' && (
          <JobsView
            onTailor={(id) => {
              setJobId(id);
              setTab('resume');
            }}
          />
        )}
        {tab === 'tracker' && <TrackerView />}
        {tab === 'profile' && <ProfileView />}
        {tab === 'settings' && <Settings info={info} />}
      </main>

      <ChatPanel checked={tab === 'resume' ? checked : []} />
    </div>
  );
}
