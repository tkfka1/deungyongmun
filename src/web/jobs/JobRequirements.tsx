import { agentMode } from '../agentMode';
import { AgentRequest, analysisTask } from '../AgentRequest';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RequirementReview, RequirementStatus } from '../../shared/job.js';
import { href } from '../ui/route';
import { errorMessage, jobsApi } from './api';
import './requirements.css';

const kinds = { required: '필수', preferred: '우대', responsibility: '업무', other: '기타' };
const labels = { resume: '이력서에 있음', career: '경력에만 있음', review: '확인 필요' };

export function JobRequirements({ jobId }: { jobId: string }) {
  const [data, setData] = useState<RequirementReview | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<RequirementStatus | null>(null);
  const current = useRef<AbortController | null>(null);

  const load = useCallback(
    async (ai: boolean) => {
      const controller = new AbortController();
      current.current?.abort();
      current.current = controller;
      setBusy(true);
      setError('');
      try {
        const next = await jobsApi.requirements(jobId, ai, controller.signal);
        if (controller.signal.aborted) return;
        setData(next);
        setFilter(null);
      } catch (err) {
        if (!controller.signal.aborted) setError(errorMessage(err));
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    },
    [jobId],
  );

  useEffect(() => {
    void load(false);
    return () => current.current?.abort();
  }, [load]);

  const rows = data?.requirements ?? [];
  const statuses = Object.keys(labels) as RequirementStatus[];
  const count = (status: RequirementStatus) => rows.filter((row) => row.status === status).length;

  return (
    <section className="dym-job-detail__full dym-requirements hk-stack hk-gap-2" aria-labelledby="job-requirements-title">
      <div className="dym-job-section-header hk-cluster">
        <h3 id="job-requirements-title">공고 요건별 근거</h3>
        {error && (
          <button type="button" className="hk-btn hk-btn--sm" onClick={() => void load(false)}>
            다시 확인
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="hk-text-ui hk-text-warning">
          {error}
        </p>
      )}
      {!data && busy && (
        <p className="hk-text-ui hk-text-muted" role="status">
          경력과 이력서를 비교하고 있습니다.
        </p>
      )}
      {data &&
        (!rows.length ? (
          <p className="hk-text-ui hk-text-muted">비교할 요건이 없습니다. 공고 본문에 업무나 자격 요건을 추가하세요.</p>
        ) : (
          <>
            <div className="hk-cluster" role="group" aria-label="근거별 요건 보기">
              {statuses.map((status) => (
                <button
                  key={status}
                  type="button"
                  disabled={!count(status)}
                  className="hk-btn hk-btn--sm"
                  aria-pressed={filter === status}
                  onClick={() => setFilter(filter === status ? null : status)}
                >
                  {labels[status]} {count(status)}
                </button>
              ))}
            </div>
            <p className="hk-text-ui hk-text-muted">
              {data.resumeTitle ? `비교 문서 · ${data.resumeTitle}` : '경력 기록만 비교합니다.'} · 키워드가 일치하는 문장입니다. 실제 요건 충족 여부는 직접
              확인하세요.
            </p>
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: 높이가 제한된 요건 목록을 키보드로 스크롤할 수 있어야 한다. */}
            <ul className="dym-requirements__list" aria-label="공고 요건 목록" tabIndex={0}>
              {rows
                .filter((row) => !filter || row.status === filter)
                .map((row) => (
                  <li key={row.text}>
                    <span className="hk-badge">{kinds[row.kind]}</span>
                    <div>
                      <strong>{row.text}</strong>
                      {row.evidence.map((item) => (
                        <p className="hk-text-ui hk-text-muted" key={item.source + item.title + item.excerpt}>
                          {item.source === 'resume' ? '이력서' : '경력'} · {item.title} — {item.excerpt}
                        </p>
                      ))}
                      {row.missing.length > 0 && <p className="hk-text-ui hk-text-warning">추가 확인 · {row.missing.join(', ')}</p>}
                    </div>
                    <span className={`hk-badge${row.status === 'resume' ? ' hk-badge--success' : row.status === 'review' ? ' hk-badge--warning' : ''}`}>
                      {labels[row.status]}
                    </span>
                  </li>
                ))}
            </ul>
            {data.truncated && <p className="hk-text-ui hk-text-muted">요건이 많아 처음 40개만 비교했습니다.</p>}
            <div className="hk-cluster">
              <a className="hk-btn hk-btn--sm" href={href('profile')}>
                포트폴리오 보완하기
              </a>
              {agentMode ? (
                <>
                  <AgentRequest label="Muse로 요건 분류" task={analysisTask([jobId])} />
                  <span className="hk-help">{data.source === 'agent' ? '에이전트가 저장한 분류입니다.' : '공고 원문의 구분을 따릅니다.'}</span>
                </>
              ) : (
                <>
                  <button type="button" className="hk-btn hk-btn--sm" disabled={busy} onClick={() => void load(data.source !== 'ai')}>
                    {busy ? '분류 중…' : data.source === 'ai' ? '기본 분류로 돌아가기' : 'AI로 요건 분류'}
                  </button>
                  <span role="status" className="hk-text-ui hk-text-muted">
                    {data.source === 'fallback'
                      ? 'AI 결과를 확인할 수 없어 기본 분류를 표시합니다.'
                      : data.source === 'ai'
                        ? '이번 화면에만 AI 분류를 적용했습니다.'
                        : 'AI 분류 시 공고 문장만 전송합니다.'}
                  </span>
                </>
              )}
            </div>
          </>
        ))}
    </section>
  );
}
