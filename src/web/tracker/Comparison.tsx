import { Fragment, useId, useState, type ReactNode } from 'react';
import type { ApplicationVersion } from '../jobs/api';
import { Icon } from '../ui/Icon';
import './comparison.css';

interface Props {
  versions: ApplicationVersion[];
  current: ApplicationVersion;
  submittedVersion: number | null;
  renderPaper: (entry: ApplicationVersion, showPdf: boolean) => ReactNode;
  children?: ReactNode;
}

export function Comparison({ versions, current, submittedVersion, renderPaper, children }: Props) {
  const papersId = useId();
  const [selected, setSelected] = useState<number | null>(null);
  const index = versions.findIndex((v) => v.version === current.version);
  const adjacent = versions[index - 1] ?? versions[index + 1];
  const options = versions.filter((v) => v.version !== current.version);
  // 비교 대상으로 고른 버전을 본문에서 열면 같은 문서를 두 번 보여 주지 않는다.
  const target = selected === null ? undefined : (options.find((v) => v.version === selected) ?? adjacent);

  // 한쪽이 PDF면 상대편도 같은 인쇄 기준으로 보여 준다. 두 편집본은 렌더링 없이 바로 연다.
  const showPdf = [current, target].some((v) => v && (v.hasSubmissionPdf || v.version === submittedVersion));
  return (
    <>
      <div className="dym-versions__controls">
        {children}
        {adjacent && (
          <div className="dym-comparison">
            <div className="hk-select">
              <select aria-label="비교할 버전" aria-controls={papersId} value={target?.version ?? ''} onChange={(e) => setSelected(Number(e.target.value))}>
                <option value="" disabled>
                  비교할 버전
                </option>
                {options.map((v) => (
                  <option key={v.version} value={v.version}>
                    v{v.version}
                    {v.version === submittedVersion ? ' · 제출본' : ''}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              className="hk-btn hk-btn--sm"
              aria-controls={papersId}
              aria-pressed={!!target}
              onClick={() => setSelected(target ? null : adjacent.version)}
            >
              <Icon name={target ? 'x' : 'copy'} small />
              {target ? '비교 닫기' : index > 0 ? '이전 버전과 비교' : '다음 버전과 비교'}
            </button>
            <span className="hk-visually-hidden" role="status">
              {target ? `v${target.version}, v${current.version} 비교 중` : `v${current.version} 보기`}
            </span>
          </div>
        )}
      </div>
      <div id={papersId} className="dym-versions__papers" data-compare={!!target}>
        {target && <Fragment key={target.version}>{renderPaper(target, showPdf)}</Fragment>}
        <Fragment key={current.version}>{renderPaper(current, showPdf)}</Fragment>
      </div>
    </>
  );
}
