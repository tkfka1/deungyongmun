import { useId } from 'react';
import type { ContentReview, ReviewFinding } from '../../shared/preparation';
import './preparation.css';

const viewpoints = {
  recruiter: '채용담당자 관점',
  practitioner: '현업 담당자 관점',
  language: '한국어 문체',
} as const;

interface Props {
  review: ContentReview;
  ai?: boolean;
  onLocate?: (finding: ReviewFinding) => void;
}

function groupFindings(findings: ReviewFinding[]) {
  const groups = new Map<string, { reason: string; suggestion: string; locations: ReviewFinding[] }>();
  for (const finding of findings) {
    const { reason, suggestion } = finding;
    const key = JSON.stringify([reason, suggestion]);
    const group = groups.get(key);
    if (group) group.locations.push(finding);
    else groups.set(key, { reason, suggestion, locations: [finding] });
  }
  let start = 1;
  return [...groups].map(([key, group]) => {
    const numbered = { ...group, key, start };
    start += group.locations.length;
    return numbered;
  });
}

export function ContentReviewPanel({ review, ai = false, onLocate }: Props) {
  const title = useId();
  const origin = review.source === 'submission' ? '제출용 PDF에서 읽은 본문' : review.source === 'editor' ? '편집본의 제목과 본문' : '초안의 제목과 본문';
  return (
    <section aria-labelledby={title} className="dym-content-review hk-stack hk-gap-2">
      <h4 id={title} className="hk-label">
        {ai ? 'AI 검토 의견' : '서류 내용 검토'}
      </h4>
      <p className="hk-help">
        {ai ? (
          '선택한 AI가 초안을 읽고 제안한 내용입니다. 경력 원문을 확인한 뒤 필요한 부분만 직접 수정해 주세요.'
        ) : (
          <>
            {origin}을 자동으로 점검했습니다. {review.requiredCount > 0 && `공고의 필수요건 ${review.requiredCount}개와 대조했습니다.`}
          </>
        )}
      </p>
      {review.findings.length === 0 ? (
        <p className="hk-text-ui">수정 제안이 없습니다. 제출 전 본인의 역할과 결과가 사실과 일치하는지 확인해 주세요.</p>
      ) : (
        <>
          {(Object.keys(viewpoints) as ReviewFinding['perspective'][]).map((key) => {
            const findings = review.findings.filter((f) => f.perspective === key);
            if (!findings.length)
              return (
                <p key={key} className="dym-content-review__empty hk-help">
                  {viewpoints[key]} · 제안 없음
                </p>
              );
            const groups = groupFindings(findings);
            return (
              <details key={key}>
                <summary>
                  {viewpoints[key]} · {groups.length}건{groups.length < findings.length && ` · ${findings.length}곳`}
                </summary>
                <ul className="dym-content-review__findings">
                  {groups.map(({ key, reason, suggestion, locations, start }) => (
                    <li key={key}>
                      <div className="hk-stack hk-gap-1">
                        <strong>{reason}</strong>
                        <p>{suggestion}</p>
                      </div>
                      <ol start={start} className="dym-content-review__locations">
                        {locations.map((f, index) => {
                          const where = `${f.page ? `${f.page}쪽 · ` : ''}${f.location}`;
                          return (
                            <li key={JSON.stringify([f.code, f.itemId ?? f.entryId, where, f.excerpt])}>
                              <div className="hk-cluster">
                                <strong className="hk-label">{where}</strong>
                                {onLocate && (f.itemId || f.entryId) && (
                                  <button
                                    className="hk-btn hk-btn--sm"
                                    type="button"
                                    aria-label={`${start + index}번 · ${where} 수정 위치로 이동`}
                                    onClick={() => onLocate(f)}
                                  >
                                    수정 위치로 이동
                                  </button>
                                )}
                              </div>
                              {f.excerpt && <blockquote className="hk-text-muted">{f.excerpt}</blockquote>}
                            </li>
                          );
                        })}
                      </ol>
                    </li>
                  ))}
                </ul>
              </details>
            );
          })}
          {review.truncated && <p className="hk-help">항목별로 최대 8건씩 표시합니다.</p>}
        </>
      )}
    </section>
  );
}
