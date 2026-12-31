import { agentMode } from './agentMode';
import { AgentDialog, analysisTask } from './AgentRequest';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JobInsight } from '../shared/job';
import { aiApi, type ProviderView } from './aiApi';
import { request } from './api';
import { errorMessage, jobsApi, JobsApiError, type JobListItem } from './jobs/api';
import { findJobsTask } from './jobs/muse';
import { JobCoverArt } from './jobs/JobCoverArt';
import { Row } from './ui/browse';
import { FormDialog } from './ui/FormDialog';
import { Icon } from './ui/Icon';
import { ErrorBanner } from './ui/parts';
import { href } from './ui/route';
import { toast, withHk } from './ui/hk';

const levels = { strong: '잘 맞음', possible: '지원 가능성 있음', check: '보완 필요', unknown: '판단 보류' };
export const APPLY_HINT = '‘지원’을 누르면 내 목록에만 추가됩니다. 회사에 서류를 보내지 않습니다.';

export function FitLabel({ info, compact = false }: { info: JobInsight; compact?: boolean }) {
  const today = todayLocal();
  const expired = info.deadline && info.deadline < today;
  return (
    <span className="dym-fit" data-level={expired ? 'expired' : info.level}>
      <strong className="dym-match">{info.score === null ? '비교 자료 부족' : `${info.score}% 일치`}</strong>
      {expired ? <span>접수 기한 지남</span> : info.score !== null && !compact && <span>{levels[info.level]}</span>}
    </span>
  );
}

export function useInsights(profileId: string, tick: number) {
  const [data, setData] = useState<Map<string, JobInsight>>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  // 공고를 다시 불러오는 동안 완료된 AI 분석은 이전 목록 응답보다 우선한다.
  const completed = useRef(new Map<string, JobInsight>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: 공고 변경 또는 재시도 때마다 서버의 최신 결과를 읽는다.
  useEffect(() => {
    const ctrl = new AbortController();
    completed.current.clear();
    setError('');
    setLoading(true);
    request<JobInsight[]>('/api/jobs/insights', { headers: { 'X-Dym-Profile': profileId }, signal: ctrl.signal })
      .then((rows) => {
        if (!ctrl.signal.aborted) {
          const next = new Map(rows.map((item) => [item.jobId, item]));
          for (const [id, item] of completed.current) next.set(id, item);
          setData(next);
        }
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) {
          setData(completed.current.size ? new Map(completed.current) : undefined);
          setError(errorMessage(e));
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [profileId, tick, retry]);
  return {
    data,
    error,
    loading,
    reload: () => setRetry((n) => n + 1),
    update: (row: JobInsight) => {
      completed.current.set(row.jobId, row);
      setData((old) => new Map(old).set(row.jobId, row));
    },
  };
}

type AnalysisProps = {
  previous?: JobInsight;
  jobs: JobListItem[];
  providers: ProviderView[];
  update: (result: JobInsight) => void;
  close: () => void;
};
function Analysis({ jobs, providers, update, close, previous }: AnalysisProps) {
  const available = providers.filter((p) => p.enabled);
  const [chosen, setChosen] = useState('');
  const provider = available.find((p) => p.id === chosen) ?? available.find((p) => p.isDefault) ?? available[0];
  const id = provider?.id;
  const [model, setModel] = useState('');
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof aiApi.models>>>();
  const [warning, setWarning] = useState('');
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [remaining, setRemaining] = useState(jobs);
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);
  useEffect(() => {
    let active = true;
    setCatalog(undefined);
    setWarning('');
    if (id)
      void aiApi
        .models(id)
        .then((c) => {
          if (active) setCatalog(c);
        })
        .catch(() => {
          if (active) setWarning('모델 목록을 가져오지 못해 기본 모델을 사용합니다.');
        });
    return () => {
      active = false;
    };
  }, [id]);
  async function start() {
    if (!id || ctrl.current) return;
    const runner = new AbortController();
    ctrl.current = runner;
    setError('');
    const failed: JobListItem[] = [];
    let reason = '';
    for (const [i, job] of remaining.entries()) {
      setProgress(`${i + 1} / ${remaining.length} · ${job.company} 분석 중`);
      try {
        const row = await jobsApi.analyze(job.id, id, model || undefined, runner.signal);
        if (runner.signal.aborted) return;
        update(row);
      } catch (e) {
        if (runner.signal.aborted) return;
        failed.push(job);
        reason = errorMessage(e);
        if (e instanceof JobsApiError && e.status === 429) {
          ctrl.current = null;
          setProgress('');
          const pending = [...failed, ...remaining.slice(i + 1)];
          setRemaining(pending);
          setError(`${reason} 남은 공고 ${pending.length}건만 다시 분석합니다.`);
          return;
        }
      }
    }
    ctrl.current = null;
    setProgress('');
    if (failed.length) {
      setRemaining(failed);
      setError(`${failed.length}건을 분석하지 못했습니다. ${reason}${jobs.length > 1 ? ' 실패한 공고만 다시 시도할 수 있습니다.' : ''}`);
      return;
    }
    toast(`공고 ${jobs.length}건의 AI 분석을 마쳤습니다.`);
    close();
  }
  return (
    <FormDialog
      open
      title="공고 AI 분석"
      busy={!!progress}
      onClose={() => {
        ctrl.current?.abort();
        close();
      }}
      submitLabel={!id ? 'AI 연결 설정' : progress ? '분석 중…' : `${remaining.length}건 분석하기`}
      onSubmit={() => {
        if (!id) {
          close();
          window.location.hash = href('settings');
        } else void start();
      }}
      error={error}
    >
      <div className="hk-stack dym-insight-dialog">
        <strong>{jobs.length === 1 ? `${jobs[0].company} · ${jobs[0].title}` : `현재 목록의 공고 ${jobs.length}건`}</strong>
        {previous && (
          <p>
            <AnalysisRecord info={previous} providers={providers} />
          </p>
        )}
        <p className="hk-text-muted hk-text-ui">공고 문장만 AI에 보냅니다.</p>
        {provider ? (
          <div className="dym-two">
            <label className="hk-field">
              <span className="hk-label">분석용 AI</span>
              <span className="hk-select">
                <select
                  value={id}
                  disabled={!!progress}
                  onChange={(e) => {
                    setChosen(e.target.value);
                    setModel('');
                  }}
                >
                  {available.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </span>
            </label>
            <label className="hk-field">
              <span className="hk-label">분석 모델</span>
              <span className="hk-select">
                <select value={model} disabled={!!progress} onChange={(e) => setModel(e.target.value)}>
                  <option value="">기본 모델{catalog?.current ? ` · ${catalog.current}` : ''}</option>
                  {catalog?.options.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </span>
            </label>
          </div>
        ) : (
          <p>설정에서 사용할 AI를 먼저 연결하세요.</p>
        )}
        {warning && <p className="hk-text-warning">{warning}</p>}
        {progress && <p role="status">{progress} · 취소해도 완료한 결과는 남습니다.</p>}
      </div>
    </FormDialog>
  );
}

type Insights = ReturnType<typeof useInsights>;

interface Props {
  jobs: JobListItem[];
  insights: Insights;
  providers: ProviderView[];
  inProgress: string[];
  selectedId: string | null;
  byFit: boolean;
  applyingId: string | null;
  onApply: (jobId: string) => void;
  filtered: boolean;
}

function todayLocal() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function analysisSource(info: JobInsight, providers: ProviderView[]) {
  if (info.source === 'agent') return '에이전트 분류';
  if (info.source !== 'ai') return '기본 비교';
  const provider = providers.find((p) => p.id === info.providerId)?.label ?? info.providerId ?? 'AI';
  if (agentMode) return [provider, info.reportedModel || info.model || '모델 미기록'].join(' · ');
  const model = info.reportedModel || (info.model ? `설정 모델 ${info.model}` : '기본 모델');
  return `${provider} · ${model}`;
}

export function AnalysisRecord({ info, providers }: { info: JobInsight; providers: ProviderView[] }) {
  if (info.source === 'local') return <span>기본 비교</span>;
  return (
    <span>
      {info.source === 'agent' ? (
        '에이전트 분류'
      ) : (
        <>
          {agentMode ? '이전 AI 분석' : 'AI 분석'} · {analysisSource(info, providers)}
        </>
      )}
      {!agentMode && info.source === 'ai' && !info.reportedModel && !info.model && ' (세부 모델명 미기록)'}
      {info.analyzedAt && (
        <>
          {' '}
          · <time dateTime={info.analyzedAt}>{new Date(info.analyzedAt).toLocaleDateString('ko-KR')}</time>
        </>
      )}
    </span>
  );
}

function ranked(jobs: JobListItem[], data: Insights['data']) {
  return [...jobs].sort((a, b) => (data?.get(b.id)?.score ?? -1) - (data?.get(a.id)?.score ?? -1));
}

function canRecommend(job: JobListItem, data: Insights['data'], today: string) {
  const deadline = data?.get(job.id)?.deadline;
  return !job.applicationId && job.status !== 'hidden' && (!deadline || deadline >= today);
}

type ApplyProps = Pick<Props, 'onApply' | 'applyingId'>;

function ApplyAction({ job, applyingId, onApply, featured = false }: ApplyProps & { job: JobListItem; featured?: boolean }) {
  if (job.applicationId)
    return (
      <a className="hk-btn hk-btn--sm dym-board__apply" aria-label={`${job.company} ${job.title} 지원 공고 보기`} href={href('tracker', job.applicationId)}>
        <Icon name="check" small />
        지원 공고
      </a>
    );
  return (
    <button
      type="button"
      className="hk-btn hk-btn--sm dym-board__apply"
      aria-label={featured ? '추천 공고 지원 목록에 추가' : `${job.company} ${job.title} 지원`}
      aria-describedby="board-apply-hint"
      title="지원 공고에 추가"
      aria-busy={applyingId === job.id || undefined}
      disabled={applyingId !== null}
      onClick={() => onApply(job.id)}
    >
      <Icon name="plus" small />
      지원
    </button>
  );
}

export function JobFeature({ jobs, data, providers, ...apply }: ApplyProps & { jobs: JobListItem[]; data: Insights['data']; providers: ProviderView[] }) {
  const [active, setActive] = useState<string>();
  const gesture = useRef<{ x: number; y: number } | null>(null);
  const today = todayLocal();
  const choices = useMemo(
    () =>
      ranked(
        jobs.filter((j) => canRecommend(j, data, today)),
        data,
      ).slice(0, 6),
    [jobs, data, today],
  );
  const index = Math.max(
    0,
    choices.findIndex((j) => j.id === active),
  );
  const job = choices[index];
  if (!job) return null;
  const info = data?.get(job.id);
  const move = (direction: number) => setActive(choices[(index + direction + choices.length) % choices.length].id);
  const meta = [job.location, job.experience].filter(Boolean).join(' · ');
  return (
    <section
      className="dym-job-feature dym-hero"
      aria-label="추천 공고"
      onTouchStart={(e) => {
        const t = e.touches[0];
        gesture.current = e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
      }}
      onTouchCancel={() => {
        gesture.current = null;
      }}
      onTouchEnd={(e) => {
        const start = gesture.current;
        gesture.current = null;
        if (!start || !e.changedTouches.length || choices.length < 2) return;
        const dx = e.changedTouches[0].clientX - start.x;
        const dy = e.changedTouches[0].clientY - start.y;
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 2) move(dx > 0 ? -1 : 1);
      }}
    >
      <JobCoverArt key={job.id} job={job} size="wide" />
      <div className="dym-job-feature__body" aria-live="polite" aria-atomic="true">
        <h2 className="dym-job-feature__title">{job.title}</h2>
        <div className="dym-job-feature__meta">
          <strong>{job.company}</strong>
          {info && info.score !== null && (
            <button
              className="hk-btn hk-btn--ghost hk-btn--sm dym-score"
              type="button"
              popoverTarget="job-comparison-info"
              aria-label={`${info.score}% 일치 · ${info.source === 'ai' ? '저장된 AI 분석 · ' : ''}${analysisSource(info, providers)}`}
            >
              <FitLabel info={info} compact />
              <Icon name="chevron-down" small />
            </button>
          )}
          {(meta || info?.deadline) && (
            <span className="dym-job-place">
              {meta}
              {info?.deadline && (
                <time dateTime={info.deadline}>
                  {meta && ' · '}
                  {info.deadline.slice(5).replace('-', '.')} 마감
                </time>
              )}
            </span>
          )}
        </div>
        <div className="dym-job-feature__actions">
          <a className="hk-btn dym-play" href={href('jobs', job.id)}>
            공고 보기 <Icon name="chevron-right" small />
          </a>
          <ApplyAction job={job} featured {...apply} />
        </div>
      </div>
      {info && info.score !== null && (
        <div className="dym-comparison-info" id="job-comparison-info" popover="auto">
          <div className="dym-head">
            <FitLabel info={info} />
            <button
              type="button"
              className="hk-btn hk-btn--ghost hk-btn--sm hk-btn--icon"
              aria-label="비교 닫기"
              popoverTarget="job-comparison-info"
              popoverTargetAction="hide"
            >
              <Icon name="x" small />
            </button>
          </div>
          <p>
            <AnalysisRecord info={info} providers={providers} />
          </p>
          {!!info.matched.length && (
            <p>
              <strong>일치</strong>
              {info.matched.join(' · ')}
            </p>
          )}
          {!!info.missing.length && (
            <p>
              <strong>확인</strong>
              {info.missing.join(' · ')}
            </p>
          )}
        </div>
      )}
      {choices.length > 1 && (
        <div className="dym-job-feature__pager">
          <div className="dym-job-pages">
            {choices.map((item, i) => (
              <button
                key={item.id}
                type="button"
                aria-label={`추천 ${i + 1} · ${item.company}`}
                aria-current={index === i ? 'true' : undefined}
                onClick={() => setActive(item.id)}
              />
            ))}
          </div>
          <button type="button" className="hk-btn hk-btn--icon" aria-label="이전 추천 공고" onClick={() => move(-1)}>
            <Icon name="chevron-left" />
          </button>
          <button type="button" className="hk-btn hk-btn--icon" aria-label="다음 추천 공고" onClick={() => move(1)}>
            <Icon name="chevron-right" />
          </button>
        </div>
      )}
    </section>
  );
}

function Poster({
  job,
  info,
  draft,
  primary = false,
  showSaved = false,
  deadline = false,
}: {
  job: JobListItem;
  info?: JobInsight;
  draft?: boolean;
  primary?: boolean;
  showSaved?: boolean;
  deadline?: boolean;
}) {
  const expired = info?.deadline && info.deadline < todayLocal();
  return (
    <>
      <span className="dym-job-poster">
        <JobCoverArt job={job} size="thumb" />
        {showSaved && job.status === 'saved' && (
          <span className="dym-job-bookmark" title="저장">
            <Icon name="bookmark" small />
            <span className="hk-visually-hidden">저장</span>
          </span>
        )}
        {primary && (draft || job.documentCount > 0) && (
          <span className={draft ? 'dym-job-doc-state' : 'dym-job-doc-state dym-on-focus'}>
            <Icon name="file" small />
            {draft ? '임시 초안' : info?.resumeId ? '이력서 보기' : '지원 서류'}
            {job.documentCount > 0 && <span>서류 {job.documentCount}개</span>}
          </span>
        )}
      </span>
      <span className="dym-job-caption">
        <span className="dym-job-caption__company">
          <strong>{job.company}</strong>
          {expired ? (
            <span>접수 기한 지남</span>
          ) : deadline && info?.deadline ? (
            <time dateTime={info.deadline}>{info.deadline.slice(5).replace('-', '.')} 마감</time>
          ) : info && info.score !== null ? (
            <FitLabel info={info} compact />
          ) : null}
        </span>
        <span className="dym-job-caption__title">{job.title}</span>
      </span>
    </>
  );
}

function Collections({ jobs, data }: { jobs: JobListItem[]; data: Insights['data'] }) {
  const today = todayLocal();
  const open = jobs.filter((j) => canRecommend(j, data, today));
  const soon = Date.parse(today) + 7 * 86400000;
  const deadline = (j: JobListItem) => data?.get(j.id)?.deadline ?? '';
  const collections = [
    {
      id: 'match',
      title: '높은 일치율',
      items: ranked(
        open.filter((j) => data?.get(j.id)?.level === 'strong'),
        data,
      ),
    },
    { id: 'deadline', title: '마감 임박', items: open.filter((j) => Date.parse(deadline(j)) <= soon).sort((a, b) => deadline(a).localeCompare(deadline(b))) },
    { id: 'saved', title: '저장한 공고', items: jobs.filter((j) => j.status === 'saved') },
    { id: 'check', title: '요건 확인', items: open.filter((j) => data?.get(j.id)?.level === 'check') },
  ];
  return collections
    .filter(({ items }) => items.length && items.length < jobs.length)
    .map(({ id, title, items }) => (
      <Row key={id} id={`jobs-${id}`} title={title}>
        {items.map((job) => {
          const info = data?.get(job.id);
          return (
            <li key={job.id}>
              <a className="dym-card dym-job-short" href={href('jobs', job.id)}>
                <Poster job={job} info={info} deadline={id === 'deadline'} />
              </a>
            </li>
          );
        })}
      </Row>
    ));
}

function AnalysisDialog({ selection, insights, providers, close }: Pick<Props, 'insights' | 'providers'> & { selection: JobListItem[]; close: () => void }) {
  if (!selection.length) return null;
  const last = selection.length === 1 ? insights.data?.get(selection[0].id) : undefined;
  return agentMode ? (
    <AgentDialog title={`공고 ${selection.length}건 분석 요청`} task={analysisTask(selection.map((row) => row.id))} close={close} />
  ) : (
    <Analysis previous={last} jobs={selection} providers={providers} update={insights.update} close={close} />
  );
}

export function JobMenu({
  jobs,
  insights,
  providers,
  collect,
  refresh,
}: Pick<Props, 'jobs' | 'insights' | 'providers'> & { collect: () => void; refresh: () => void }) {
  const [selection, setSelection] = useState<JobListItem[]>([]);
  const menu = useRef<HTMLDivElement>(null);
  const [finding, setFinding] = useState(false);
  const comparable = jobs.filter((j) => insights.data?.get(j.id)?.score != null);
  const fresh = comparable.filter((j) => insights.data?.get(j.id)?.source !== (agentMode ? 'agent' : 'ai'));
  const batch = fresh.length ? fresh : comparable;
  useEffect(() => {
    if (menu.current)
      withHk((hk) => {
        if (menu.current) hk.initMenus(menu.current);
      });
  }, []);
  return (
    <div className="dym-job-menu" ref={menu}>
      <button
        type="button"
        className="hk-btn hk-btn--icon hk-btn--ghost"
        aria-label="공고 관리"
        title="공고 관리"
        aria-haspopup="menu"
        aria-expanded="false"
        popoverTarget="job-operations"
      >
        <Icon name="more" />
      </button>
      <div id="job-operations" popover="auto" role="menu" aria-label="공고 관리" className="hk-menu">
        {agentMode && (
          <button type="button" role="menuitem" className="hk-menu__item" onClick={() => setFinding(true)}>
            <Icon name="search" small /> Muse로 공고 찾기
          </button>
        )}
        <button type="button" role="menuitem" className="hk-menu__item" onClick={collect}>
          <Icon name="download" small />
          원티드에서 가져오기
        </button>
        {jobs.length > 0 && (
          <button type="button" role="menuitem" className="hk-menu__item" disabled={insights.loading} onClick={refresh}>
            <Icon name="refresh" small />
            다시 비교
          </button>
        )}
        {batch.length > 0 && (
          <button type="button" role="menuitem" className="hk-menu__item" disabled={insights.loading} onClick={() => setSelection(batch)}>
            <Icon name="target" small />
            {agentMode ? 'Muse 분석 요청' : fresh.length ? 'AI 분석' : 'AI 재분석'} {batch.length}건
          </button>
        )}
      </div>
      {finding && <AgentDialog title="Muse로 공고 찾기" task={findJobsTask} close={() => setFinding(false)} />}
      <AnalysisDialog selection={selection} insights={insights} providers={providers} close={() => setSelection([])} />
    </div>
  );
}

export function Home({ jobs, insights, providers, inProgress, selectedId, byFit, applyingId, onApply, filtered }: Props) {
  const [selection, setSelection] = useState<JobListItem[]>([]);
  const { data } = insights;
  const showSaved = jobs.some((job) => job.status !== 'saved');
  const rows = useMemo(() => (byFit ? ranked(jobs, data) : jobs), [jobs, byFit, data]);
  return (
    <section className="dym-board" aria-label="공고별 포트폴리오 분석">
      {insights.error && (
        <div className="hk-cluster">
          <ErrorBanner message={insights.error} />
          <button className="hk-btn hk-btn--sm" onClick={insights.reload} type="button">
            분석 다시 불러오기
          </button>
        </div>
      )}
      <Row key={byFit ? 'fit' : 'recent'} id="jobs-all" externalHeading title={filtered ? '검색 결과' : '전체 공고'} label="공고 목록">
        {rows.map((job) => {
          const info = data?.get(job.id);
          const ai = info?.source === (agentMode ? 'agent' : 'ai');
          const action = `${agentMode ? 'Muse' : 'AI'} ${ai ? '재분석' : '분석'}`;
          return (
            <li key={job.id} className="dym-board__row dym-card">
              <a href={href('jobs', job.id)} aria-current={selectedId === job.id ? 'true' : undefined} className="dym-board__link">
                <Poster job={job} info={info} draft={inProgress.includes(job.id)} showSaved={showSaved} primary />
              </a>
              {info?.score != null && (
                <button
                  type="button"
                  className="hk-btn hk-btn--sm dym-assess dym-on-focus"
                  disabled={insights.loading}
                  aria-label={`${job.company} ${job.title} ${action}`}
                  title={`${action} · ${analysisSource(info, providers)}`}
                  onClick={() => setSelection([job])}
                >
                  <Icon name="target" small />
                  {action}
                </button>
              )}
              <ApplyAction job={job} applyingId={applyingId} onApply={onApply} />
            </li>
          );
        })}
      </Row>
      {!filtered && <Collections jobs={jobs} data={data} />}
      <span id="board-apply-hint" hidden>
        {APPLY_HINT}
      </span>
      <AnalysisDialog selection={selection} insights={insights} providers={providers} close={() => setSelection([])} />
    </section>
  );
}
