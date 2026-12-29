import { agentMode } from './agentMode';
import { AgentDialog, analysisTask } from './AgentRequest';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JobInsight } from '../shared/job';
import { aiApi, type ProviderView } from './aiApi';
import { request } from './api';
import { errorMessage, jobsApi, JobsApiError, type JobListItem } from './jobs/api';
import { JobLandscape } from './jobs/JobLandscape';
import { Row } from './ui/browse';
import { FormDialog } from './ui/FormDialog';
import { Icon } from './ui/Icon';
import { ErrorBanner } from './ui/parts';
import { href } from './ui/route';
import { toast } from './ui/hk';

const levels = { strong: '잘 맞음', possible: '지원 가능성 있음', check: '보완 필요', unknown: '판단 보류' };
export const APPLY_HINT = '‘지원’을 누르면 내 목록에만 추가됩니다. 회사에 서류를 보내지 않습니다.';

export function FitLabel({ info }: { info: JobInsight }) {
  const today = todayLocal();
  const expired = info.deadline && info.deadline < today;
  return (
    <span className="dym-fit" data-level={expired ? 'expired' : info.level}>
      <strong className="dym-match">{info.score === null ? '비교 자료 부족' : `${info.score}% 일치`}</strong>
      {expired ? <span>접수 기한 지남</span> : info.score !== null && <span>{levels[info.level]}</span>}
    </span>
  );
}

export function useInsights(tick: number) {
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
    request<JobInsight[]>('/api/jobs/insights', { signal: ctrl.signal })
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
  }, [tick, retry]);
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
        <p>분석하기를 누르면 선택한 AI가 공고의 업무와 필수·우대 요건을 구분합니다.</p>
        <p className="hk-text-muted hk-text-ui">공고 문장만 AI에 보냅니다. 내 경력과 비교하고 일치율을 계산하는 작업은 이 서버에서 처리합니다.</p>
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
  if (info.source === 'local') return <span>기본 비교 · 서버에서 자동으로 계산했습니다.</span>;
  return (
    <span>
      {info.source === 'agent' ? (
        '에이전트가 분류한 요건으로 계산했습니다.'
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

export function JobFeature({ jobs, data, providers }: { jobs: JobListItem[]; data: Insights['data']; providers: ProviderView[] }) {
  const [active, setActive] = useState<string>();
  const today = todayLocal();
  const choices = useMemo(() => {
    const open = jobs.filter((j) => canRecommend(j, data, today));
    return ranked(open, data).slice(0, 6);
  }, [jobs, data, today]);
  const index = Math.max(
    0,
    choices.findIndex((j) => j.id === active),
  );
  const job = choices[index];
  if (!job) return null;
  const info = data?.get(job.id);
  const move = (direction: number) => setActive(choices[(index + direction + choices.length) % choices.length].id);
  const meta = [job.location, job.experience].filter(Boolean).join(' · ');
  const matches = info?.matched
    .filter((item) => !job.experience?.includes(item))
    .slice(0, 5)
    .join(' · ');
  return (
    <section className="dym-job-feature dym-hero" aria-label="추천 공고">
      <JobLandscape key={job.id} identity={job.id} wide variant={index} />
      <div className="dym-job-feature__body" aria-live="polite" aria-atomic="true">
        <p className="dym-job-feature__title">
          <span>{job.company}</span>
          {job.title}
        </p>
        <div className="dym-job-feature__meta">
          {info && <FitLabel info={info} />}
          {meta && <span>{meta}</span>}
          {info?.deadline && <time dateTime={info.deadline}>{info.deadline.slice(5).replace('-', '.')} 마감</time>}
        </div>
        {info && (
          <p className="dym-job-feature__summary">
            {matches ? (
              <>
                <strong>일치한 요건</strong>
                {matches}
              </>
            ) : (
              info.summary
            )}
            {!!matches && !!info.missing.length && (
              <span>
                <strong>확인 필요</strong>
                {info.missing.slice(0, 3).join(' · ')}
              </span>
            )}
          </p>
        )}
        <div className="dym-job-feature__actions">
          <a className="hk-btn dym-play" href={href('jobs', job.id)}>
            <Icon name={info?.resumeId ? 'file' : 'briefcase'} />
            공고 보기
          </a>
          {info && (
            <>
              <button className="hk-btn hk-btn--ghost hk-btn--sm dym-source-button" type="button" popoverTarget="job-comparison-info">
                <Icon name="info" small />
                <span>
                  {info.source === 'agent'
                    ? '에이전트 분류 · 서버에서 계산'
                    : info.source === 'ai'
                      ? `${agentMode ? '이전' : '저장된'} AI 분석 · ${analysisSource(info, providers)}`
                      : '기본 비교 · 서버에서 자동 계산'}
                </span>
              </button>
              <div className="dym-comparison-info" id="job-comparison-info" popover="auto">
                <div className="dym-head">
                  <strong>일치율 계산 기준</strong>
                  <button
                    type="button"
                    className="hk-btn hk-btn--ghost hk-btn--sm hk-btn--icon"
                    aria-label="설명 닫기"
                    popoverTarget="job-comparison-info"
                    popoverTargetAction="hide"
                  >
                    <Icon name="x" small />
                  </button>
                </div>
                <p>
                  <AnalysisRecord info={info} providers={providers} />
                </p>
                {agentMode ? (
                  <p>등용문은 AI를 직접 호출하지 않습니다. 연결한 에이전트에서 공고 요건을 분류하고 저장하면 일치율에 반영됩니다.</p>
                ) : (
                  <>
                    <p>
                      {info.source === 'ai' ? '이전에 AI가 분류한 공고 요건을 사용했습니다.' : '공고 문장에서 요건을 찾았습니다.'} 홈을 열 때 AI를 호출하지
                      않습니다.
                    </p>
                    <p>AI 분석을 실행하면 공고 문장만 선택한 AI에 보내 업무와 필수·우대 요건을 구분합니다.</p>
                  </>
                )}
                <p>
                  서버가 {info.basis === 'resume' ? '일반 이력서' : '포트폴리오'}와 비교해 일치율을 계산합니다. 필수 요건의 비중이 가장 높습니다. 이 수치는 합격
                  확률을 뜻하지 않습니다.
                </p>
              </div>
            </>
          )}
        </div>
      </div>
      {choices.length > 1 && (
        <div className="dym-job-feature__pager">
          <span aria-hidden="true">
            {index + 1} / {choices.length}
          </span>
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

function Poster({ job, variant, showSaved = false }: { job: JobListItem; variant?: number; showSaved?: boolean }) {
  return (
    <span className="dym-job-poster">
      <JobLandscape identity={job.id} variant={variant} />
      <span className="dym-job-poster__title">
        <span>
          {job.company}
          {showSaved && job.status === 'saved' && <span className="dym-job-poster__saved">저장</span>}
        </span>
        <strong>{job.title}</strong>
      </span>
    </span>
  );
}

function Collections({ jobs, data, variants }: { jobs: JobListItem[]; data: Insights['data']; variants: Map<string, number> }) {
  const today = todayLocal();
  const open = jobs.filter((j) => canRecommend(j, data, today));
  const soon = Date.parse(today) + 7 * 86400000;
  const deadline = (j: JobListItem) => data?.get(j.id)?.deadline ?? '';
  const collections = [
    {
      id: 'match',
      title: '경력과 잘 맞는 공고',
      items: ranked(
        open.filter((j) => data?.get(j.id)?.level === 'strong'),
        data,
      ),
    },
    { id: 'deadline', title: '마감 임박', items: open.filter((j) => Date.parse(deadline(j)) <= soon).sort((a, b) => deadline(a).localeCompare(deadline(b))) },
    { id: 'saved', title: '저장한 공고', items: jobs.filter((j) => j.status === 'saved') },
    { id: 'check', title: '확인할 요건이 있는 공고', items: open.filter((j) => data?.get(j.id)?.level === 'check') },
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
                <Poster job={job} variant={variants.get(job.id)} />
                {info && (
                  <span className="dym-job-short__meta">
                    <FitLabel info={info} />
                    {info.deadline && <time dateTime={info.deadline}>{info.deadline.slice(5).replace('-', '.')} 마감</time>}
                  </span>
                )}
              </a>
            </li>
          );
        })}
      </Row>
    ));
}

export function Home({ jobs, insights, providers, inProgress, selectedId, byFit, applyingId, onApply, filtered }: Props) {
  const [selection, setSelection] = useState<JobListItem[]>([]);
  const { data } = insights;
  const rows = useMemo(() => (byFit ? ranked(jobs, data) : jobs), [jobs, byFit, data]);
  const variants = useMemo(() => new Map((data ? Array.from(data.keys()) : jobs.map((j) => j.id)).map((id, i) => [id, i % 6])), [data, jobs]);
  const showSaved = rows.some((job) => job.status !== 'saved');
  const comparable = rows.filter((j) => data?.get(j.id)?.score != null);
  const fresh = comparable.filter((j) => data?.get(j.id)?.source !== (agentMode ? 'agent' : 'ai'));
  const batch = fresh.length ? fresh : comparable;
  const basis = data?.values().next().value?.basis === 'resume' ? '일반 이력서' : '포트폴리오';
  const last = selection.length === 1 ? data?.get(selection[0].id) : undefined;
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
      <Row
        key={byFit ? 'fit' : 'recent'}
        id="jobs-all"
        title={filtered ? '검색 및 필터 결과' : '전체 공고'}
        label="공고 목록"
        more={
          <>
            <span role="status">{jobs.length.toLocaleString('ko-KR')}건</span>
            {batch.length > 0 && (
              <button className="hk-btn hk-btn--sm hk-btn--ghost dym-batch" type="button" disabled={insights.loading} onClick={() => setSelection(batch)}>
                <Icon name="target" small />
                {agentMode ? 'Muse 분석 요청' : fresh.length ? 'AI 분석' : 'AI 재분석'} {batch.length}건
              </button>
            )}
          </>
        }
      >
        {rows.map((job) => {
          const info = data?.get(job.id);
          const matched = info?.matched.slice(0, 3).join(' · ');
          const missing = info?.missing.slice(0, 3).join(' · ');
          const ai = info?.source === (agentMode ? 'agent' : 'ai');
          return (
            <li key={job.id} className="dym-board__row dym-card">
              <a href={href('jobs', job.id)} aria-current={selectedId === job.id ? 'true' : undefined} className="dym-board__link">
                <Poster job={job} showSaved={showSaved} variant={variants.get(job.id)} />
                <span className="dym-board__facts">
                  {info ? <FitLabel info={info} /> : <span className="dym-fit">{insights.error ? '분석 보류' : '비교 중…'}</span>}
                  <span className="dym-evidence">
                    {matched && (
                      <span>
                        <b>일치</b>
                        {matched}
                      </span>
                    )}
                    {missing && (
                      <span>
                        <b className="dym-gap">확인</b>
                        {missing}
                      </span>
                    )}
                    {!matched && !missing && info && <span>{info.summary}</span>}
                  </span>
                  <span className="dym-workfiles">
                    <strong>
                      <Icon name="file" small />
                      {info?.resumeId ? '이력서 보기' : inProgress.includes(job.id) ? '임시 초안' : '이력서 준비'}
                    </strong>
                    <span>
                      {job.documentCount ? `서류 ${job.documentCount}개` : '서류 없음'}
                      {info?.hasSubmissionPdf ? ' · PDF' : ''}
                    </span>
                    {info?.resumeId && inProgress.includes(job.id) && <span>임시 초안</span>}
                  </span>
                </span>
              </a>
              <div className="dym-job-tools">
                <div className="dym-job-tools__analysis">
                  <button
                    type="button"
                    className="hk-btn hk-btn--sm hk-btn--ghost dym-assess"
                    disabled={insights.loading || info?.score === null}
                    aria-label={`${job.company} ${job.title} ${agentMode ? 'Muse' : 'AI'} ${ai ? '재분석' : '분석'}`}
                    title={
                      info?.score === null
                        ? info.summary
                        : agentMode
                          ? 'Muse에 보낼 분석 요청 확인'
                          : ai
                            ? `${analysisSource(info, providers)} · AI 재분석`
                            : 'AI로 공고 분석'
                    }
                    onClick={() => setSelection([job])}
                  >
                    <span>
                      <Icon name="target" small />
                      {agentMode ? 'Muse 분석 요청' : ai ? 'AI 재분석' : 'AI 분석'}
                    </span>
                  </button>
                  {info && <small>{analysisSource(info, providers)}</small>}
                </div>
                {job.applicationId ? (
                  <a
                    className="hk-btn hk-btn--sm hk-btn--ghost dym-board__apply"
                    aria-label={`${job.company} ${job.title} 지원 공고 보기`}
                    href={href('tracker', job.applicationId)}
                  >
                    지원 공고 <Icon name="chevron-right" small />
                  </a>
                ) : (
                  <button
                    className="hk-btn hk-btn--sm dym-board__apply"
                    type="button"
                    aria-label={`${job.company} ${job.title} 지원`}
                    aria-describedby="board-apply-hint"
                    aria-busy={applyingId === job.id || undefined}
                    disabled={applyingId !== null}
                    onClick={() => onApply(job.id)}
                  >
                    <Icon name="plus" small />
                    지원
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </Row>
      {!filtered && <Collections jobs={jobs} data={data} variants={variants} />}
      <footer className="dym-board__info">
        <p>{basis}와 공고의 일치율은 서버에서 자동으로 계산합니다. 합격 확률과 다릅니다.</p>
        <p>
          {agentMode
            ? 'Muse에서 요건 분류를 저장한 뒤 다시 비교를 누르면 결과가 반영됩니다.'
            : 'AI 분석은 직접 실행할 때만 공고 문장을 보내고, 다음 방문에는 저장된 결과를 보여 줍니다.'}
        </p>
        <p id="board-apply-hint">{APPLY_HINT}</p>
      </footer>
      {agentMode && selection.length > 0 && (
        <AgentDialog title={`공고 ${selection.length}건 분석 요청`} task={analysisTask(selection.map((row) => row.id))} close={() => setSelection([])} />
      )}
      {!agentMode && selection.length > 0 && (
        <Analysis previous={last} jobs={selection} providers={providers} update={insights.update} close={() => setSelection([])} />
      )}
    </section>
  );
}
