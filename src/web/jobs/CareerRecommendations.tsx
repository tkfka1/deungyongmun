import { useEffect, useState } from 'react';
import type { CareerRecommendation, CareerResumeSelection } from '../../shared/career.js';
import { ErrorBanner } from '../ui/parts';
import { href } from '../ui/route';
import { errorMessage, jobsApi } from './api';

export function CareerRecommendations({
  jobId,
  busy,
  applyError,
  onDismissApplyError,
  onApply,
}: {
  jobId: string;
  busy: boolean;
  applyError: string | null;
  onDismissApplyError: () => void;
  onApply: (drafts: CareerResumeSelection[]) => void;
}) {
  const [items, setItems] = useState<CareerRecommendation[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<CareerResumeSelection[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void jobsApi
      .careerRecommendations(jobId)
      .then((result) => {
        if (active) setItems(result);
      })
      .catch((err: unknown) => {
        if (active) setError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [jobId]);

  return (
    <section className="hk-stack" aria-labelledby="job-career">
      <h3 id="job-career" className="hk-label">
        추천 경력 기록
      </h3>
      {error && <ErrorBanner message={error} onClose={() => setError(null)} />}
      {!error && !items && (
        <p className="hk-text-ui hk-text-muted" role="status">
          경력 기록을 찾고 있습니다.
        </p>
      )}
      {items?.length === 0 && (
        <p className="hk-text-ui hk-text-muted">
          공고와 연결된 기록이 없습니다. <a href={href('profile', 'career')}>경력 기록 열기</a>
        </p>
      )}
      {!!items?.length && (
        <>
          <ul className="dym-career-items">
            {items.map((item) => (
              <li key={item.id}>
                <label>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={selected.includes(item.id)}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setDrafts(null);
                      setSelected((ids) => (checked ? [...ids, item.id] : ids.filter((id) => id !== item.id)));
                    }}
                  />{' '}
                  {item.name} · {item.categoryName}
                </label>
                <p className="hk-text-ui hk-text-muted">
                  {item.related ? `${item.related.name}과 연결됨 · ${item.related.label}` : `공고 키워드 · ${item.keywords.join(', ')}`}
                </p>
                {item.detail && <p>{item.detail}</p>}
              </li>
            ))}
          </ul>
          {drafts && (
            <section className="hk-stack" aria-labelledby="career-preview-title">
              <h4 id="career-preview-title">이력서에 들어갈 문장</h4>
              <p className="hk-text-ui hk-text-muted">확인이 필요한 표현은 고치거나 지우세요. 비워 두면 항목 이름만 들어갑니다.</p>
              {drafts.map((draft) => (
                <label key={draft.id} className="hk-field">
                  <span className="hk-label">{items.find((item) => item.id === draft.id)?.name}</span>
                  <textarea
                    className="hk-textarea"
                    rows={3}
                    maxLength={5000}
                    disabled={busy}
                    value={draft.detail}
                    onChange={(event) => {
                      const detail = event.target.value;
                      setDrafts((current) => current?.map((item) => (item.id === draft.id ? { ...item, detail } : item)) ?? null);
                    }}
                  />
                </label>
              ))}
              <div className="hk-cluster">
                <button className="hk-btn" type="button" disabled={busy} onClick={() => setDrafts(null)}>
                  검토 닫기
                </button>
                <button className="hk-btn hk-btn--primary" type="button" disabled={busy} onClick={() => onApply(drafts)}>
                  검토한 문장 반영
                </button>
              </div>
            </section>
          )}
          {applyError && <ErrorBanner message={applyError} onClose={onDismissApplyError} />}
          <div className="hk-cluster">
            <button
              className="hk-btn hk-btn--primary"
              type="button"
              disabled={busy || !selected.length}
              onClick={() => setDrafts(items.filter((item) => selected.includes(item.id)).map(({ id, detail }) => ({ id, detail: detail.slice(0, 5000) })))}
            >
              이력서에 넣을 문장 검토
            </button>
          </div>
        </>
      )}
    </section>
  );
}
