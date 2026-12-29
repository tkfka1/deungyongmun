import { useEffect, useMemo, useRef, useState } from 'react';
import type { JobInsight } from '../shared/job';
import { aiApi, type ProviderView } from './aiApi';
import { request } from './api';
import { errorMessage, jobsApi, JobsApiError, type JobListItem } from './jobs/api';
import { FormDialog } from './ui/FormDialog';
import { Icon } from './ui/Icon';
import { ErrorBanner } from './ui/parts';
import { href } from './ui/route';
import { toast } from './ui/hk';

const levels = { strong: '잘 맞음', possible: '지원 가능성 있음', check: '보완 필요', unknown: '판단 보류' };
export const APPLY_HINT = '‘지원’을 누르면 내 목록에만 추가됩니다. 회사에 서류를 보내지 않습니다.';

export function FitLabel({ info }: { info: JobInsight }) {
  const now = new Date();
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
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
  jobs: JobListItem[];
  providers: ProviderView[];
  update: (result: JobInsight) => void;
  close: () => void;
};
function Analysis({ jobs, providers, update, close }: AnalysisProps) {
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
        <p>선택한 AI가 공고의 업무와 필수·우대 요건을 구분합니다.</p>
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

interface Props {
  jobs: JobListItem[];
  insights: ReturnType<typeof useInsights>;
  providers: ProviderView[];
  inProgress: string[];
  selectedId: string | null;
  byFit: boolean;
  applyingId: string | null;
  onApply: (jobId: string) => void;
}

export function Home({ jobs, insights, providers, inProgress, selectedId, byFit, applyingId, onApply }: Props) {
  const [selection, setSelection] = useState<JobListItem[]>([]);
  const { data } = insights;
  const rows = useMemo(() => (byFit ? [...jobs].sort((a, b) => (data?.get(b.id)?.score ?? -1) - (data?.get(a.id)?.score ?? -1)) : jobs), [jobs, byFit, data]);
  const comparable = rows.filter((j) => data?.get(j.id)?.score != null);
  const fresh = comparable.filter((j) => data?.get(j.id)?.source !== 'ai');
  const batch = fresh.length ? fresh : comparable;
  const basis = data?.values().next().value?.basis === 'resume' ? '일반 이력서' : '포트폴리오';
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
      <div className="dym-board__intro">
        <p>{basis} 기준으로 공고 요건을 비교합니다. 일치율은 합격 확률과 다릅니다.</p>
        <p id="board-apply-hint">{APPLY_HINT}</p>
        {batch.length > 0 && (
          <button className="hk-btn hk-btn--sm" type="button" disabled={insights.loading} onClick={() => setSelection(batch)}>
            <Icon name="target" small />
            {fresh.length ? 'AI 분석' : 'AI 재분석'} {batch.length}건
          </button>
        )}
      </div>
      <div className="dym-board__head" aria-hidden="true">
        <span>회사 · 직무</span>
        <span>일치율</span>
        <span>경험 비교</span>
        <span>맞춤 이력서</span>
        <span>분석</span>
        <span>지원 공고</span>
      </div>
      <ul className="dym-board__list" aria-label="공고 목록">
        {rows.map((job) => {
          const info = data?.get(job.id);
          const matched = info?.matched.slice(0, 4).join(' · ');
          const missing = info?.missing.slice(0, 3).join(' · ');
          const ai = info?.source === 'ai';
          const source = ai ? (providers.find((p) => p.id === info.providerId)?.label ?? info.providerId) : undefined;
          return (
            <li key={job.id} className="dym-board__row">
              <a href={href('jobs', job.id)} aria-current={selectedId === job.id ? 'true' : undefined} className="dym-board__link">
                <span className="dym-role">
                  <span className="dym-role__company">
                    {job.company}
                    {job.status === 'saved' && <span className="dym-role__saved">저장</span>}
                  </span>
                  <strong>{job.title}</strong>
                  {(job.location || job.experience) && <span className="dym-role__meta">{[job.location, job.experience].filter(Boolean).join(' · ')}</span>}
                </span>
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
                  {info?.resumeId ? (
                    <strong>
                      <Icon name="file" small />
                      이력서 보기
                    </strong>
                  ) : (
                    <span>{inProgress.includes(job.id) ? '임시 초안' : '이력서 준비'}</span>
                  )}
                  <span>
                    {job.documentCount ? `서류 ${job.documentCount}개` : '서류 없음'}
                    {info?.hasSubmissionPdf ? ' · PDF' : ''}
                  </span>
                  {info?.resumeId && inProgress.includes(job.id) && <span>임시 초안</span>}
                </span>
              </a>
              <button
                type="button"
                className="hk-btn hk-btn--sm hk-btn--ghost dym-assess"
                data-ai={ai}
                disabled={insights.loading || info?.score === null}
                aria-label={`${job.company} ${job.title} AI ${ai ? '분석 완료 · 재분석' : '분석'}`}
                title={
                  info?.score === null
                    ? info.summary
                    : ai
                      ? `${source} · ${info.model || '기본 모델'}로 분석함`
                      : '현재 기본 비교 결과를 표시하고 있습니다. AI로 공고 분석'
                }
                onClick={() => setSelection([job])}
              >
                <Icon name={ai ? 'check' : 'target'} small />
                {ai ? 'AI 분석 완료' : 'AI 분석'}
              </button>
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
            </li>
          );
        })}
      </ul>
      {selection.length > 0 && <Analysis jobs={selection} providers={providers} update={insights.update} close={() => setSelection([])} />}
    </section>
  );
}
