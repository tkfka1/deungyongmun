import { useEffect, useState } from 'react';
import { api, type ServerInfo } from './api';
import { ChatPanel } from './ChatPanel';
import { JobsView } from './jobs/JobsView';
import { Onboarding, onboardingApi, type OnboardingState } from './Onboarding';
import { ProfileView } from './profile/ProfileView';
import { ResumeView } from './ResumeView';
import { Settings } from './Settings';
import { TrackerView } from './tracker/TrackerView';
import { DialogProvider } from './ui/dialogs';
import { Icon, IconSprite, type IconName } from './ui/Icon';
import { loadHk } from './ui/hk';
import { go, href, parseRoute, useRoute, type Page } from './ui/route';
import { useWorkspace } from './workspace';

const NAV: { page: Page; label: string; icon: IconName }[] = [
  { page: 'resume', label: '이력서', icon: 'file' },
  { page: 'jobs', label: '공고', icon: 'briefcase' },
  { page: 'tracker', label: '지원 현황', icon: 'chart' },
  { page: 'profile', label: '내 경력', icon: 'user' },
];

const TITLES: Record<Page, string> = {
  resume: '이력서',
  jobs: '공고',
  tracker: '지원 현황',
  profile: '내 경력',
  settings: '설정',
  welcome: '처음 설정',
};

function NavItem({ page, label, icon, current, count }: { page: Page; label: string; icon: IconName; current: boolean; count?: number }) {
  return (
    <li>
      <a className="hk-nav__item" href={href(page)} aria-current={current ? 'page' : undefined}>
        <Icon name={icon} />
        <span className="hk-nav__text">{label}</span>
        {count ? (
          <span className="hk-nav__count">
            {count}
            <span className="hk-visually-hidden">건 검토 대기</span>
          </span>
        ) : null}
      </a>
    </li>
  );
}

export function App() {
  return (
    <DialogProvider>
      <Shell />
    </DialogProvider>
  );
}

function Shell() {
  const route = useRoute();
  const [info, setInfo] = useState<ServerInfo | null>(null);
  /** 공고 화면에서 고른 맞춤 대상 공고 */
  const [jobId, setJobId] = useState<string | null>(null);
  /** 내 경력에서 편집 중인 이력서 이름 (머리글 경로에 쓴다) */
  const [profileTitle, setProfileTitle] = useState<string | null>(null);
  const ws = useWorkspace(jobId);
  /** 처음 설정 상태. null이면 아직 모른다. */
  const [onboarding, setOnboarding] = useState<OnboardingState | null>(null);

  // 처음 접속이면 처음 설정 화면으로 보낸다.
  useEffect(() => {
    onboardingApi
      .get()
      .then((s) => {
        setOnboarding(s);
        if (!s.done && parseRoute(window.location.hash).page !== 'welcome') go('welcome', null, { replace: true });
      })
      .catch(() => setOnboarding({ done: true, profile: null, hasOwnResume: true }));
  }, []);

  // 셸이 그려진 뒤 hk.js(드로어, 채팅 시트, 대화상자, 토스트)를 붙인다.
  useEffect(() => {
    void loadHk();
    api
      .info()
      .then(setInfo)
      .catch(() => setInfo(null));
  }, []);

  // 다른 화면에서 이력서를 만들거나 고쳤을 수 있으니 이력서 화면으로 돌아오면 다시 읽는다.
  const { reloadList, selectResume, record } = ws;
  useEffect(() => {
    if (route.page !== 'resume') return;
    reloadList().then((rs) => {
      const keep = record && rs.some((r) => r.id === record.id) ? record.id : rs[0]?.id;
      if (keep) selectResume(keep);
    });
  }, [route.page]);

  useEffect(() => {
    document.title = `${TITLES[route.page]} · 등용문`;
  }, [route.page]);

  const crumb = route.page === 'profile' && profileTitle ? profileTitle : null;

  return (
    <>
      <IconSprite />
      <div className="hk-shell" data-hk-shell>
        <a className="hk-skip-link" href="#main">
          본문으로 건너뛰기
        </a>

        <div className="hk-sidebar" id="hk-sidebar" data-hk-drawer-label="메뉴">
          <div className="hk-sidebar__header">
            <a className="hk-sidebar__brand" href={href('resume')}>
              <span className="hk-sidebar__mark" aria-hidden="true">
                등
              </span>
              등용문
            </a>
            <button className="hk-btn hk-btn--icon" type="button" data-hk-action="nav-close" aria-label="메뉴 닫기">
              <Icon name="x" />
            </button>
          </div>
          <nav className="hk-sidebar__body" aria-label="주 메뉴">
            <ul className="hk-nav">
              {NAV.map((n) => (
                <NavItem key={n.page} {...n} current={route.page === n.page} count={n.page === 'resume' ? ws.pending.length : undefined} />
              ))}
            </ul>
          </nav>
          <div className="hk-sidebar__footer">
            <ul className="hk-nav">
              <NavItem page="settings" label="설정" icon="settings" current={route.page === 'settings'} />
            </ul>
            <button className="hk-nav__item" type="button" data-hk-action="theme-toggle" aria-pressed="false">
              <Icon name="moon" />
              <span className="hk-nav__text">다크 모드</span>
            </button>
          </div>
        </div>
        <div className="hk-scrim" aria-hidden="true" />

        <main className="hk-main" id="main">
          <header className="hk-main__header">
            <button
              className="hk-btn hk-btn--icon"
              type="button"
              data-hk-action="nav-toggle"
              aria-controls="hk-sidebar"
              aria-expanded="true"
              data-hk-label-open="메뉴 접기"
              data-hk-label-closed="메뉴 열기"
              aria-label="메뉴"
              data-hk-tooltip=""
            >
              <Icon name="menu" />
            </button>
            <span className="hk-main__title">
              {crumb ? (
                <>
                  <a className="hk-main__crumb" href={href('profile')}>
                    {TITLES.profile}
                  </a>
                  {crumb}
                </>
              ) : (
                TITLES[route.page]
              )}
            </span>
            <div className="hk-main__actions">
              <button
                className="hk-btn hk-btn--icon"
                type="button"
                data-hk-action="chat-toggle"
                aria-controls="hk-chat"
                aria-expanded="true"
                data-hk-label-open="채팅 닫기"
                data-hk-label-closed="채팅 열기"
                aria-label="채팅"
                data-hk-tooltip=""
              >
                <Icon name="panel-right" />
              </button>
            </div>
          </header>
          <div className="hk-main__body">
            {route.page === 'resume' && <ResumeView ws={ws} onClearJob={() => setJobId(null)} />}
            {route.page === 'jobs' && (
              <JobsView
                selectedId={route.sub}
                onTailor={(id) => {
                  setJobId(id);
                  go('resume');
                }}
              />
            )}
            {route.page === 'tracker' && <TrackerView />}
            {/* 편집 중인 내용이 화면 이동으로 사라지지 않도록 항상 띄워 두고 숨긴다. */}
            <div hidden={route.page !== 'profile'}>
              <ProfileView sub={route.page === 'profile' ? route.sub : undefined} onTitle={setProfileTitle} />
            </div>
            {route.page === 'settings' && (
              <Settings
                info={info}
                providers={ws.providers}
                onChange={ws.reloadProviders}
                onRestartOnboarding={async () => {
                  await onboardingApi.reset();
                  setOnboarding(await onboardingApi.get());
                  go('welcome');
                }}
              />
            )}
            {route.page === 'welcome' && onboarding && (
              <Onboarding
                initial={onboarding}
                providers={ws.providers}
                onProvidersChange={ws.reloadProviders}
                onDone={() => {
                  setOnboarding((s) => s && { ...s, done: true });
                  void ws.reloadList();
                }}
              />
            )}
          </div>
        </main>

        <ChatPanel ws={ws} active={route.page === 'resume'} />
      </div>
    </>
  );
}
