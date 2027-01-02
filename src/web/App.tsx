import { AgentProfile, ResumeAgent } from './AgentRequest';
import { useCallback, useEffect, useState } from 'react';
import { agentMode, serverInfo } from './agentMode';
import type { ServerInfo } from './api';
import { ChatPanel } from './ChatPanel';
import { MuseSetup } from './MuseSetup';
import { Interviews } from './interviews/Interviews';
import { JobsView } from './jobs/JobsView';
import { Onboarding, onboardingApi, type OnboardingState } from './Onboarding';
import { CareerNotes } from './profile/CareerNotes';
import { ProfileView } from './profile/ProfileView';
import { ProfileGate } from './ProfileGate';
import { type Profile, profilesApi, type ProfilesState } from './profilesApi';
import { ResumeView } from './ResumeView';
import { Settings } from './Settings';
import { Topbar } from './Topbar';
import { TrackerView } from './tracker/TrackerView';
import { DialogProvider } from './ui/dialogs';
import { loadHk, toast } from './ui/hk';
import { IconSprite } from './ui/Icon';
import { go, href, useRoute, type Page } from './ui/route';
import { useWorkspace } from './workspace';

const TITLES: Record<Page, string> = {
  home: '공고',
  resume: '이력서',
  jobs: '공고',
  tracker: '지원 공고',
  interviews: '모의면접',
  profile: '포트폴리오',
  settings: '설정',
  welcome: '처음 설정',
  profiles: '프로필',
};

function resumeConsent() {
  const authorize = new URLSearchParams(window.location.search).get('authorize');
  if (!authorize?.startsWith('/oauth/consent?')) return false;
  const destination = new URL(authorize, window.location.origin);
  if (destination.origin !== window.location.origin || destination.pathname !== '/oauth/consent' || destination.hash) return false;
  window.location.replace(destination.pathname + destination.search);
  return true;
}

export function App() {
  const [state, setState] = useState<ProfilesState | null>(null);

  const reload = useCallback(async () => {
    const next = await profilesApi.state();
    // Muse에서 먼저 연결을 시작해 이 화면에서 신규 등록한 경우에도 같은 승인 요청으로 돌아간다.
    if (next.enrollment && resumeConsent()) return;
    setState(next);
  }, []);

  useEffect(() => {
    void loadHk().then((hk) => hk.theme.set('dark'));
    void reload();
    // 서버가 「프로필을 먼저 골라 주세요」라고 하면 (다른 탭에서 지웠거나 쿠키가 없어졌을 때) 고르기로 돌아간다.
    const on = () => void reload();
    window.addEventListener('dym:profile-required', on);
    return () => window.removeEventListener('dym:profile-required', on);
  }, [reload]);

  const me = state?.profiles.find((p) => p.id === state.current) ?? null;
  const museProfile = agentMode && (me ? state?.museSetup === 'pending' && me : state?.museRequired && state.enrollment);
  const exitMuse = useCallback(
    async (destination: 'home' | 'profile') => {
      go(destination, null, { replace: true });
      await reload();
    },
    [reload],
  );

  return (
    <DialogProvider>
      <IconSprite />
      {!state ? null : museProfile ? (
        <MuseSetup key={`${museProfile.id}-${me ? 'setup' : 'enroll'}`} profile={museProfile} onExit={exitMuse} />
      ) : !me ? (
        <ProfileGate
          state={state}
          onChanged={reload}
          onEntered={() => {
            if (resumeConsent()) return;
            // 프로필을 바꾸면 화면 상태를 모두 새로 읽는다.
            go('home', null, { replace: true });
            window.location.reload();
          }}
        />
      ) : (
        <AgentProfile.Provider value={me}>
          <Shell key={me.id} me={me} state={state} reload={reload} onMuseSetup={() => setState({ ...state, museSetup: 'pending' })} />
        </AgentProfile.Provider>
      )}
    </DialogProvider>
  );
}

function Shell({ me, state, reload, onMuseSetup }: { me: Profile; state: ProfilesState; reload: () => Promise<void>; onMuseSetup: () => void }) {
  const museStart = agentMode && state.museSetup === 'seen';
  const { route, beforeLeave } = useRoute();
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [onboarding, setOnboarding] = useState<OnboardingState | null>(null);
  const ws = useWorkspace();
  const resumeEditorSub =
    route.page !== 'resume'
      ? undefined
      : route.sub === 'list'
        ? null
        : route.sub === 'import'
          ? 'import'
          : route.sub?.startsWith('edit/')
            ? route.sub.slice(5)
            : undefined;
  const resumeWorkbench = route.page === 'resume' && resumeEditorSub === undefined;
  const requestedDocument = resumeWorkbench ? route.sub : null;
  const requestedJob = requestedDocument ? (route.jobId ?? null) : null;
  const matchingDocument = ws.loadedDocument?.id === requestedDocument && ws.loadedDocument.jobId === requestedJob;
  const documentError = ws.documentError?.id === requestedDocument && ws.documentError.jobId === requestedJob ? ws.documentError.message : null;

  useEffect(() => {
    serverInfo.then(setInfo).catch(() => setInfo(null));
    onboardingApi
      .get(me.id)
      .then(setOnboarding)
      .catch(() => setOnboarding({ done: true, profile: null, hasOwnResume: true }));
  }, [me.id]);

  // 「프로필」 주소로 오면 프로필 고르기 화면(관리)으로 나간다.
  useEffect(() => {
    if (route.page !== 'profiles') return;
    void profilesApi.leave().then(() => window.location.reload());
  }, [route.page]);

  // 이력서 주소(#/resume/<id>)가 바뀌면 그 이력서를 연다. id가 없으면 가장 최근 것.
  const { reloadList, selectResume, record, setError } = ws;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 열린 이력서(record)가 바뀔 때마다 다시 읽지 않도록 주소만 본다
  useEffect(() => {
    if (!resumeWorkbench) return;
    let active = true;
    if (requestedDocument) void selectResume(requestedDocument, requestedJob);
    void reloadList()
      .then((rs) => {
        if (!active || requestedDocument) return;
        const keep = record && rs.some((r) => r.id === record.id) ? record.id : (rs.find((r) => r.documentType === '이력서') ?? rs[0])?.id;
        if (keep) void selectResume(keep, null);
      })
      .catch((err: Error) => active && setError(err.message));
    return () => {
      active = false;
    };
  }, [route.page, requestedDocument, requestedJob, resumeWorkbench, reloadList, selectResume, setError]);

  const section = route.page === 'home' ? 'jobs' : route.page;
  useEffect(() => {
    document.title = `${TITLES[section]} · 登龍門`;
    window.scrollTo(0, 0);
  }, [section]);

  const others = state.profiles.filter((p) => p.id !== me.id);
  const switchTo = async (p: Profile) => {
    if (p.locked) {
      await profilesApi.leave();
      window.location.reload();
      return;
    }
    try {
      await profilesApi.select(p.id);
      go('home', null, { replace: true });
      window.location.reload();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const leave = async () => {
    await profilesApi.leave();
    window.location.reload();
  };

  return (
    <>
      <Topbar
        page={route.page}
        me={me}
        others={others}
        pending={ws.pending.length}
        onSwitch={(p) => void switchTo(p)}
        onManage={() => void leave()}
        onLeave={() => void leave()}
      />

      {resumeWorkbench && (
        <main id="main" className="dym-page">
          {requestedDocument && !matchingDocument ? (
            <div className="hk-stack">
              <h1>이력서</h1>
              {documentError ? (
                <>
                  <p role="alert">{documentError}</p>
                  <a className="hk-btn" href={href('resume', 'list')}>
                    이력서 목록
                  </a>
                </>
              ) : (
                <p role="status" className="hk-text-ui hk-text-muted">
                  이력서를 불러오는 중입니다.
                </p>
              )}
            </div>
          ) : (
            <div className="dym-work">
              <div className="dym-work__main">
                <ResumeView ws={ws} onClearJob={() => ws.clearJob()} />
              </div>
              {agentMode ? <ResumeAgent ws={ws} /> : <ChatPanel ws={ws} />}
            </div>
          )}
        </main>
      )}

      {(route.page === 'jobs' || route.page === 'home') && (
        <JobsView
          profileId={me.id}
          beforeLeave={beforeLeave}
          museStart={museStart}
          selectedId={route.page === 'jobs' ? route.sub : null}
          providers={ws.providers}
          onResume={(id, jobId) => {
            ws.restoreJob();
            go('resume', id, { jobId });
          }}
        />
      )}

      {route.page === 'tracker' && <TrackerView selectedId={route.sub} />}
      {route.page === 'interviews' && <Interviews key={JSON.stringify([route.sub, route.jobId, route.applicationId])} route={route} />}

      {/* 편집 중인 내용이 화면 이동으로 사라지지 않도록 항상 띄워 두고 숨긴다. */}
      <ProfileView sub={resumeEditorSub} jobId={route.jobId} applicationId={route.applicationId} onTitle={() => undefined} />
      {route.page === 'profile' && <CareerNotes profileId={me.id} museStart={museStart} onMuseSetup={onMuseSetup} />}

      {route.page === 'settings' && (
        <Settings
          profile={me}
          info={info}
          providers={ws.providers}
          onChange={ws.reloadProviders}
          onRestartOnboarding={async () => {
            if (museStart) return onMuseSetup();
            await onboardingApi.reset(me.id);
            setOnboarding(await onboardingApi.get(me.id));
            go('welcome');
          }}
          onManageProfiles={() => void leave()}
        />
      )}

      {route.page === 'welcome' && onboarding && (
        <Onboarding
          initial={onboarding}
          profileId={me.id}
          profileName={me.name}
          providers={ws.providers}
          onProvidersChange={ws.reloadProviders}
          onDone={() => {
            setOnboarding((s) => s && { ...s, done: true });
            void ws.reloadList();
            void reload();
          }}
        />
      )}
    </>
  );
}
