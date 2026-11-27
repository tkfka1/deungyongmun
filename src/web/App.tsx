import { useEffect, useState } from 'react';
import { api, type ServerInfo } from './api';
import { ChatPanel } from './ChatPanel';
import { JobsView } from './jobs/JobsView';
import { ProfileView } from './profile/ProfileView';
import { ResumeView } from './ResumeView';
import { Settings } from './Settings';
import { TrackerView } from './tracker/TrackerView';
import { useWorkspace } from './workspace';

type Tab = 'jobs' | 'resume' | 'tracker' | 'profile' | 'settings';

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'jobs', label: '공고', icon: '📋' },
  { id: 'resume', label: '이력서', icon: '📄' },
  { id: 'tracker', label: '지원 현황', icon: '📌' },
  { id: 'profile', label: '내 경력', icon: '🧠' },
];

export function App() {
  const [tab, setTab] = useState<Tab>('resume');
  const [info, setInfo] = useState<ServerInfo | null>(null);
  /** 공고 탭에서 고른 맞춤 대상 공고 */
  const [jobId, setJobId] = useState<string | null>(null);
  const ws = useWorkspace(jobId);

  useEffect(() => {
    api.info().then(setInfo).catch(() => setInfo(null));
  }, []);

  // 다른 탭에서 이력서를 만들거나 고쳤을 수 있으니 이력서 탭으로 돌아오면 다시 읽는다.
  const { reloadList, selectResume, record } = ws;
  useEffect(() => {
    if (tab !== 'resume') return;
    reloadList().then((rs) => {
      const keep = record && rs.some((r) => r.id === record.id) ? record.id : rs[0]?.id;
      if (keep) selectResume(keep);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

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
            {t.id === 'resume' && ws.pending.length > 0 && <span className="dot">{ws.pending.length}</span>}
          </button>
        ))}
        <div className="spacer" />
        <button className={tab === 'settings' ? 'on' : ''} onClick={() => setTab('settings')}>
          <span className="icon">⚙️</span>설정
        </button>
      </nav>

      <main className="main">
        {tab === 'resume' && <ResumeView ws={ws} onClearJob={() => setJobId(null)} />}
        {tab === 'jobs' && (
          <JobsView
            onTailor={(id) => {
              setJobId(id);
              setTab('resume');
            }}
          />
        )}
        {tab === 'tracker' && <TrackerView />}
        {/* 편집 중인 내용이 탭 이동으로 사라지지 않도록 항상 띄워 두고 숨긴다. */}
        <div className="tab-keep" hidden={tab !== 'profile'}>
          <ProfileView />
        </div>
        {tab === 'settings' && <Settings info={info} providers={ws.providers} onChange={ws.reloadProviders} />}
      </main>

      <ChatPanel ws={ws} active={tab === 'resume'} onOpenSettings={() => setTab('settings')} />
    </div>
  );
}
