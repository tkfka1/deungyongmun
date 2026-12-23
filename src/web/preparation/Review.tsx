import { useState, useEffect } from 'react';
import { changedText, type ArchiveSummary, type SubmissionReview } from '../../shared/preparation';
import { request, type ResumeSummary } from '../api';
import { errorMessage } from '../jobs/api';
import { toast } from '../ui/hk';
import { useDialogs } from '../ui/dialogs';
import { ContentReviewPanel } from './ContentReviewPanel';
import { Practice } from './Practice';

type ArchivesProps = { jobId: string; position: string; archives: ArchiveSummary[]; refresh: () => Promise<void> };

function Extracted({ pages }: { pages: string[] }) {
  return (
    <details>
      <summary>PDF에서 읽은 글 보기</summary>
      <div className="dym-preparation__diff">
        {pages.map((page, i) => (
          <div key={i}>
            <strong>{i + 1}쪽</strong>
            <p>{page || '글자 없음'}</p>
          </div>
        ))}
      </div>
    </details>
  );
}

export function Archives({ jobId, position, archives, refresh }: ArchivesProps) {
  const [selected, setSelected] = useState<{ id: string; pages: string[] }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialogs = useDialogs();
  if (!archives.length) return null;
  const path = `/api/archives/${encodeURIComponent(jobId)}/`;
  async function open(id: string) {
    if (selected?.id === id) return setSelected(undefined);
    setBusy(true);
    setError('');
    try {
      setSelected({ id, pages: await request<string[]>(`${path + id}/text`) });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  async function remove(item: ArchiveSummary) {
    if (
      !(await dialogs.confirm({
        title: '보관한 제출본을 삭제할까요?',
        body: `${item.title} 보관본 한 건을 삭제합니다. 이 작업은 되돌릴 수 없습니다.`,
        action: '삭제',
        danger: true,
      }))
    )
      return;
    setBusy(true);
    setError('');
    try {
      await request(path + item.id, { method: 'DELETE' });
      setSelected(undefined);
      await refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="dym-preparation hk-text-ui">
      <summary>보관한 제출본 {archives.length}건</summary>
      {error && (
        <p role="alert" className="hk-text-warning">
          {error}
        </p>
      )}
      {archives.map((item) => (
        <div className="dym-preparation__document hk-stack hk-gap-2" key={item.id}>
          <strong>{item.title}</strong>
          <p className="hk-text-muted">
            {new Date(item.createdAt).toLocaleString('ko-KR')} · {item.origin === 'editor' ? '편집본' : '제출용'} · {item.pages}쪽
          </p>
          <div className="hk-cluster">
            <a className="hk-btn hk-btn--sm" href={`${path + item.id}/pdf`} download>
              보관 PDF
            </a>
            <button type="button" className="hk-btn hk-btn--sm" disabled={busy} onClick={() => void open(item.id)}>
              {selected?.id === item.id ? '접기' : '내용 확인'}
            </button>
            <button type="button" className="hk-btn hk-btn--ghost hk-btn--sm" disabled={busy} onClick={() => void remove(item)}>
              보관본 삭제
            </button>
          </div>
          {selected?.id === item.id && (
            <>
              <Extracted pages={selected.pages} />
              <Practice pages={selected.pages} position={position} />
            </>
          )}
        </div>
      ))}
    </details>
  );
}

export function Review({ jobId, position, document, archives, refresh }: ArchivesProps & { document: ResumeSummary }) {
  const url = `/api/review/${encodeURIComponent(jobId)}/${encodeURIComponent(document.id)}`;
  const archiveUrl = `/api/archives/${encodeURIComponent(jobId)}`;
  const [target, setTarget] = useState(document.documentType.includes('경력기술서') ? 7 : 3);
  const [goal, setGoal] = useState(target);
  const [review, setReview] = useState<SubmissionReview>();
  const [diff, setDiff] = useState<ReturnType<typeof changedText>>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [archiveId, setArchiveId] = useState('');
  const options = archives.filter((a) => a.resumeId === document.id);
  const selected = options.find((a) => a.id === archiveId) ?? options[0];
  useEffect(() => {
    const ctrl = new AbortController();
    setBusy('PDF를 검사하고 있습니다.');
    setError('');
    setDiff(undefined);
    setReview(undefined);
    request<SubmissionReview>(`${url}?target=${goal}`, { signal: ctrl.signal })
      .then((v) => {
        if (!ctrl.signal.aborted) setReview(v);
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(errorMessage(e));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setBusy('');
      });
    return () => ctrl.abort();
  }, [url, goal]);
  async function archive() {
    if (!review) return;
    setBusy('제출본을 보관하고 있습니다.');
    setError('');
    try {
      const { id } = await request<{ id: string }>(archiveUrl, {
        method: 'POST',
        body: JSON.stringify({ resumeId: document.id, fingerprint: review.fingerprint }),
      });
      setArchiveId(id);
      setDiff(undefined);
      toast('이 공고에 PDF 사본을 보관했습니다.');
      await refresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy('');
    }
  }
  async function compare() {
    if (!review || !selected) return;
    setBusy('보관본과 비교하고 있습니다.');
    setError('');
    try {
      const before = await request<string[]>(`${archiveUrl}/${selected.id}/text`);
      setDiff(changedText(before, review.text));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy('');
    }
  }
  return (
    <div className="dym-preparation hk-stack hk-gap-3 hk-text-ui">
      <div className="hk-cluster">
        <label className="hk-cluster">
          목표 쪽수
          <input
            type="number"
            className="hk-input dym-preparation__target"
            min={1}
            max={50}
            value={target || ''}
            onChange={(e) => setTarget(Number(e.target.value))}
          />
        </label>
        <button
          type="button"
          className="hk-btn hk-btn--sm"
          disabled={!!busy || target === goal || !Number.isInteger(target) || target < 1 || target > 50}
          onClick={() => setGoal(target)}
        >
          목표 적용
        </button>
      </div>
      {busy && <p role="status">{busy}</p>}
      {error && (
        <p role="alert" className="hk-text-warning">
          {error}
        </p>
      )}
      {review && (
        <>
          <strong>
            {review.origin === 'editor' ? '편집본 PDF' : '제출용 PDF'} · {review.pages}쪽 / 목표 {goal}쪽{' '}
            {review.pages > goal && ` · ${review.pages - goal}쪽 초과`}
          </strong>
          {review.origin === 'submission' && (
            <p className="hk-text-muted">올려 둔 제출용 파일을 검사했습니다. 편집본의 수정은 이 파일에 자동으로 반영되지 않습니다.</p>
          )}
          {review.warnings.length ? (
            review.warnings.map((w) => (
              <p key={w} className="hk-text-warning">
                {w}
              </p>
            ))
          ) : (
            <p>텍스트 추출과 기본 항목 검사에서 문제가 발견되지 않았습니다. 마지막으로 PDF 배치를 확인하세요.</p>
          )}
          {review.compactPages !== null && (
            <div className="hk-cluster">
              컴팩트 서식 {review.compactPages}쪽
              {review.compactPages < review.pages && (
                <a className="hk-btn hk-btn--sm" href={`${url}/compact`} download>
                  컴팩트 PDF 받기
                </a>
              )}
            </div>
          )}
          {review.contentReview && review.text.some((page) => page.trim()) && <ContentReviewPanel review={review.contentReview} />}
          <Extracted pages={review.text} />
          <div className="hk-cluster">
            <button type="button" className="hk-btn hk-btn--sm" disabled={!!busy} onClick={() => void archive()}>
              제출본 보관
            </button>
            <Practice pages={review.text} position={position} />
          </div>
          <p className="hk-text-muted">검사한 버전을 이 공고에 PDF로 보관합니다. 외부에 전송하지 않습니다.</p>
          {selected && (
            <div className="hk-cluster">
              <label className="hk-field">
                <span className="hk-label">비교할 제출본</span>
                <span className="hk-select">
                  <select
                    disabled={!!busy}
                    value={selected.id}
                    onChange={(e) => {
                      setArchiveId(e.target.value);
                      setDiff(undefined);
                    }}
                  >
                    {options.map((a) => (
                      <option value={a.id} key={a.id}>
                        {new Date(a.createdAt).toLocaleString('ko-KR')} · {a.pages}쪽
                      </option>
                    ))}
                  </select>
                </span>
              </label>
              <button type="button" className="hk-btn hk-btn--sm" disabled={!!busy} onClick={() => void compare()}>
                보관본과 비교
              </button>
            </div>
          )}
          {diff && (
            <div className="dym-preparation__diff">
              <strong>
                추출한 문장 기준 · 삭제 {diff.removed.length}건 · 추가 {diff.added.length}건
              </strong>
              {diff.removed.map((line, i) => (
                <p key={i} className="hk-text-warning">
                  삭제 · {line}
                </p>
              ))}
              {diff.added.map((line, i) => (
                <p key={i}>추가 · {line}</p>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
