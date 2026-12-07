import { useEffect, useState } from 'react';
import { CAREER_KINDS, type CareerRecommendation } from '../../shared/career.js';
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
  onApply: (ids: string[]) => void;
}) {
  const [items, setItems] = useState<CareerRecommendation[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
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
                      setSelected((ids) => (checked ? [...ids, item.id] : ids.filter((id) => id !== item.id)));
                    }}
                  />{' '}
                  {item.name} · {CAREER_KINDS[item.kind]}
                </label>
                <p className="hk-text-ui hk-text-muted">
                  {item.related ? `${item.related.name}과 연결됨 · ${item.related.label}` : `공고 키워드 · ${item.keywords.join(', ')}`}
                </p>
                {item.detail && <p>{item.detail}</p>}
              </li>
            ))}
          </ul>
          {applyError && <ErrorBanner message={applyError} onClose={onDismissApplyError} />}
          <div className="hk-cluster">
            <button className="hk-btn hk-btn--primary" type="button" disabled={busy || !selected.length} onClick={() => onApply(selected)}>
              선택한 경력을 공고용 이력서에 넣기
            </button>
          </div>
        </>
      )}
    </section>
  );
}
