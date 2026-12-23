import { useEffect, useRef, useState } from 'react';
import type { ContentReview, DraftKind, ReviewFinding } from '../../shared/preparation';
import { errorMessage } from '../jobs/api';
import { ContentReviewPanel } from './ContentReviewPanel';
import type { draftSession } from './draftSession';

interface Inspection {
  review: ContentReview;
  ai?: ContentReview;
  warning?: string;
}
interface Props {
  kind: DraftKind;
  session: ReturnType<typeof draftSession>;
  edits: Record<string, string>;
  revision?: string;
  provider: string;
  model: string;
  disabled: boolean;
}

function locate({ entryId, itemId }: ReviewFinding) {
  const field = document.getElementById(`draft-field-${itemId ?? entryId}`) ?? document.getElementById(`draft-entry-${entryId}`);
  field?.focus({ preventScroll: true });
  field?.scrollIntoView({ block: 'center' });
}

export function DraftInspection({ kind, session, edits, revision, provider, model, disabled }: Props) {
  const [result, setResult] = useState<Inspection>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = useRef<AbortController | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 문서, 입력 또는 검토 모델이 바뀌면 이전 의견을 지우고 요청도 취소한다.
  useEffect(() => {
    setResult(undefined);
    setError('');
    setBusy(false);
    return () => current.current?.abort();
  }, [edits, kind, session, provider, model]);
  async function inspect(useAI: boolean) {
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setError('');
    setBusy(true);
    try {
      const input = { kind, edits, revision, ...(useAI ? { providerId: provider, model: model || undefined } : {}) };
      const response = await session.post('inspect', input, revision, signal);
      const next: Inspection = await response.json();
      if (!signal.aborted) setResult(next);
    } catch (e) {
      if (!signal.aborted) setError(errorMessage(e));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return (
    <div className="hk-stack hk-gap-2">
      <div className="hk-cluster">
        <button className="hk-btn hk-btn--sm" type="button" disabled={disabled || busy} onClick={() => void inspect(false)}>
          본문 검토
        </button>
        {provider && (
          <button className="hk-btn hk-btn--sm" type="button" disabled={disabled || busy} onClick={() => void inspect(true)}>
            AI로 추가 검토
          </button>
        )}
        {busy && <span role="status">공고와 문장을 대조하고 있습니다.</span>}
        {busy && (
          <button
            className="hk-btn hk-btn--sm"
            type="button"
            onClick={() => {
              current.current?.abort();
              setBusy(false);
            }}
          >
            검토 취소
          </button>
        )}
      </div>
      {!result && <p className="hk-help">채용담당자와 현업 담당자 관점에서 읽고 문체와 근거를 확인합니다. 본문은 자동으로 바뀌지 않습니다.</p>}
      {provider && <p className="hk-help">추가 검토를 누르면 이 문서의 제목과 본문, 관련 근거와 공고 요건을 선택한 AI에 보냅니다.</p>}
      {error && (
        <p role="alert" className="hk-text-warning">
          {error}
        </p>
      )}
      {result?.warning && (
        <p role="alert" className="hk-text-warning">
          {result.warning}
        </p>
      )}
      {result?.ai && <ContentReviewPanel ai review={result.ai} onLocate={locate} />}
      {result && <ContentReviewPanel review={result.review} onLocate={locate} />}
    </div>
  );
}
