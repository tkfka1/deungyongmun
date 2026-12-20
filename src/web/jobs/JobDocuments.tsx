import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { DRAFT_NAMES, type DraftCheckpoint, type RestoredDraft, type ArchiveSummary, type SourceChange } from '../../shared/preparation';
import { Drafts } from '../preparation/Drafts';
import { Archives, Review } from '../preparation/Review';
import { api, request, type ResumeSummary } from '../api';
import { useDialogs } from '../ui/dialogs';
import { toast } from '../ui/hk';
import { Icon } from '../ui/Icon';
import { ErrorBanner } from '../ui/parts';
import { href } from '../ui/route';
import { errorMessage, jobsApi, type JobDocumentsState } from './api';

interface Props extends Pick<JobDocumentsState, 'documents' | 'tailoredResumeId'> {
  jobId: string;
  position: string;
  onOpen: (documentId: string) => void;
  onDirty: (dirty: boolean) => void;
  onDraftChange: (hasDraft: boolean) => void;
  onChange: (state: JobDocumentsState) => void;
}

export function JobDocuments({ jobId, position, documents, tailoredResumeId, onOpen, onChange, onDirty, onDraftChange }: Props) {
  const dialogs = useDialogs();
  const titleId = useId();
  const selectId = useId();
  const [choosing, setChoosing] = useState(false);
  const [available, setAvailable] = useState<ResumeSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [primary, setPrimary] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState<{ initial?: SourceChange; restored?: RestoredDraft }>();
  const url = `/api/preparation/${encodeURIComponent(jobId)}`;
  const [checkpoint, setCheckpoint] = useState<DraftCheckpoint | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    request<DraftCheckpoint | null>(`${url}/checkpoint`, { signal: ctrl.signal })
      .then((value) => {
        if (!ctrl.signal.aborted) setCheckpoint(value);
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(errorMessage(e));
      });
    return () => ctrl.abort();
  }, [url]);
  function changeCheckpoint(next: DraftCheckpoint | null) {
    setCheckpoint(next);
    onDraftChange(!!next);
  }
  async function restore() {
    setBusy(true);
    setError(null);
    try {
      const restored = await request<RestoredDraft>(`${url}/restore`, { method: 'POST', body: '{}' });
      setPreparing({ restored });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function removeDraft() {
    if (
      !checkpoint ||
      !(await dialogs.confirm({
        title: '임시 초안을 삭제할까요?',
        body: '이 공고에서 임시 저장한 내용만 삭제합니다. 저장이 끝난 문서는 그대로 유지됩니다.',
        action: '임시 초안 삭제',
        danger: true,
      }))
    )
      return;
    setBusy(true);
    setError(null);
    try {
      await request(`${url}/checkpoint/${checkpoint.revision}`, { method: 'DELETE' });
      changeCheckpoint(null);
      toast('임시 초안을 삭제했습니다.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const [reviewId, setReviewId] = useState('');
  const [archives, setArchives] = useState<ArchiveSummary[]>([]);
  const [changes, setChanges] = useState<SourceChange[]>([]);
  const refresh = useCallback(async () => setArchives(await request<ArchiveSummary[]>(`/api/archives/${encodeURIComponent(jobId)}`)), [jobId]);
  useEffect(() => {
    void refresh().catch((e) => setError(errorMessage(e)));
  }, [refresh]);
  useEffect(() => {
    const ctrl = new AbortController();
    if (documents.length)
      request<SourceChange[]>(`/api/preparation/${encodeURIComponent(jobId)}/changes`, { signal: ctrl.signal })
        .then(setChanges)
        .catch((e) => {
          if (!ctrl.signal.aborted) setError(errorMessage(e));
        });
    return () => ctrl.abort();
  }, [jobId, documents]);
  const selected = available?.find((item) => item.id === selectedId);
  const choices = available?.filter((item) => !documents.some((document) => document.id === item.id));

  async function openPicker() {
    setChoosing(true);
    setAvailable(null);
    setSelectedId('');
    setPrimary(false);
    setError(null);
    try {
      setAvailable(await api.resumes());
    } catch (err) {
      setError(errorMessage(err));
      setChoosing(false);
    }
  }

  async function mutate(action: () => Promise<JobDocumentsState>, notice: string) {
    setBusy(true);
    setError(null);
    try {
      onChange(await action());
      toast(notice);
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function link(event: FormEvent) {
    event.preventDefault();
    if (!selected || busy) return;
    const saved = await mutate(() => jobsApi.linkDocument(jobId, selected.id, primary), '지원 서류를 연결했습니다.');
    if (saved) setChoosing(false);
  }

  async function unlink(documentId: string, title: string) {
    const confirmed = await dialogs.confirm({
      title: '지원 서류 연결을 해제할까요?',
      body: `「${title}」 문서는 이력서 목록에서 계속 열 수 있습니다.`,
      action: '연결 해제',
    });
    if (confirmed) await mutate(() => jobsApi.unlinkDocument(jobId, documentId), '지원 서류 연결을 해제했습니다.');
  }

  return (
    <section className="hk-stack dym-job-documents dym-job-detail__full" aria-labelledby={titleId}>
      <div className="hk-cluster dym-job-section-header dym-job-documents__header">
        <h3 id={titleId}>지원 서류</h3>
        {!choosing && !preparing && (
          <button className="hk-btn hk-btn--primary hk-btn--sm" type="button" disabled={busy} onClick={() => setPreparing({})}>
            서류 준비
          </button>
        )}
        {!choosing && !preparing && (
          <button className="hk-btn hk-btn--sm" type="button" onClick={() => void openPicker()} disabled={busy}>
            <Icon name="plus" small /> 문서 연결
          </button>
        )}
      </div>
      {checkpoint && !preparing && !choosing && (
        <div className="dym-checkpoint hk-cluster">
          <div className="hk-stack hk-gap-1">
            <strong>임시 초안 · {checkpoint.kinds.map((kind) => DRAFT_NAMES[kind]).join(', ')}</strong>
            <span className="hk-text-ui hk-text-muted">{new Date(checkpoint.savedAt).toLocaleString('ko-KR')} 저장</span>
            {checkpoint.stale && <span className="hk-text-ui hk-text-warning">공고나 경력이 변경되었습니다.</span>}
          </div>
          <button type="button" className="hk-btn hk-btn--sm" onClick={() => void restore()} disabled={busy}>
            {checkpoint.stale ? '이전 초안 보기' : '이어서 작성'}
          </button>
          <button type="button" className="hk-btn hk-btn--sm hk-btn--ghost" aria-label="임시 초안 삭제" disabled={busy} onClick={() => void removeDraft()}>
            <Icon name="trash" small />
            삭제
          </button>
        </div>
      )}
      {preparing && (
        <Drafts
          jobId={jobId}
          onDirty={onDirty}
          checkpoint={checkpoint}
          onCheckpoint={changeCheckpoint}
          restored={preparing.restored}
          initial={preparing.initial}
          onSaved={async () => onChange(await jobsApi.get(jobId))}
          onClose={() => setPreparing(undefined)}
        />
      )}
      {error && <ErrorBanner message={error} onClose={() => setError(null)} />}
      {documents.length === 0 && !choosing && !preparing && !checkpoint && (
        <p className="hk-text-ui hk-text-muted dym-job-detail__description">아직 연결된 지원 서류가 없습니다.</p>
      )}
      {documents.length > 0 && (
        <ul className="hk-list" aria-label="연결된 지원 서류">
          {documents.map((document) => (
            <li className="hk-list__item dym-job-documents__row" key={document.id}>
              <div className="hk-list__main">
                <span className="hk-list__meta">
                  {document.documentType}
                  {document.id === tailoredResumeId && <span className="hk-badge hk-badge--success">대표 이력서</span>}
                </span>
                <a
                  className="hk-list__title"
                  href={href('resume', document.id, jobId)}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    onOpen(document.id);
                  }}
                >
                  {document.title}
                </a>
              </div>
              <div className="hk-cluster dym-job-documents__actions">
                <button
                  type="button"
                  className="hk-btn hk-btn--sm"
                  aria-expanded={reviewId === document.id}
                  onClick={() => setReviewId(reviewId === document.id ? '' : document.id)}
                >
                  {reviewId === document.id ? '검사 닫기' : '제출 전 검사'}
                </button>
                <a
                  className="hk-btn hk-btn--sm"
                  href={`/api/resumes/${encodeURIComponent(document.id)}/${document.hasSubmissionPdf ? 'submission-pdf' : 'pdf'}`}
                  aria-label={`${document.title} ${document.hasSubmissionPdf ? '제출용 PDF' : '편집본 PDF'}`}
                  download
                >
                  <Icon name="download" small /> {document.hasSubmissionPdf ? '제출용 PDF' : '편집본 PDF'}
                </a>
                <button
                  className="hk-btn hk-btn--ghost hk-btn--sm"
                  type="button"
                  disabled={busy}
                  onClick={() => void unlink(document.id, document.title)}
                  aria-label={`${document.title} 연결 해제`}
                >
                  연결 해제
                </button>
              </div>
              {changes
                .filter((change) => change.id === document.id)
                .map((change) => (
                  <div key={change.id} className="hk-cluster hk-text-ui hk-text-warning">
                    근거 변경 · {change.changes.join(', ')}
                    <button type="button" className="hk-btn hk-btn--sm" disabled={!!preparing || choosing} onClick={() => setPreparing({ initial: change })}>
                      최신 기록으로 새 초안
                    </button>
                  </div>
                ))}
              {reviewId === document.id && <Review jobId={jobId} document={document} archives={archives} refresh={refresh} position={position} />}
            </li>
          ))}
        </ul>
      )}
      <Archives jobId={jobId} archives={archives} refresh={refresh} position={position} />
      {choosing && (
        <form className="hk-stack" onSubmit={(event) => void link(event)}>
          {!choices ? (
            <p className="hk-text-ui hk-text-muted" role="status">
              이력서 목록을 불러오는 중입니다.
            </p>
          ) : choices.length > 0 ? (
            <>
              <label className="hk-field" htmlFor={selectId}>
                <span className="hk-label">연결할 문서</span>
                <span className="hk-select">
                  <select id={selectId} value={selectedId} onChange={(event) => setSelectedId(event.target.value)} disabled={busy} required>
                    <option value="">문서를 선택하세요</option>
                    {choices.map((document) => (
                      <option key={document.id} value={document.id}>
                        {document.title} · {document.documentType}
                      </option>
                    ))}
                  </select>
                </span>
              </label>
              <label className="hk-check">
                <input type="checkbox" checked={primary} disabled={busy} onChange={(event) => setPrimary(event.target.checked)} />이 공고의 대표 이력서로 사용
              </label>
            </>
          ) : (
            <p className="hk-text-ui hk-text-muted">
              연결할 다른 문서가 없습니다. <a href={href('resume', 'list')}>이력서 목록 열기</a>
            </p>
          )}
          <div className="hk-cluster">
            {choices && choices.length > 0 && (
              <button className="hk-btn hk-btn--primary hk-btn--sm" type="submit" disabled={!selected || busy}>
                문서 연결
              </button>
            )}
            <button className="hk-btn hk-btn--ghost hk-btn--sm" type="button" disabled={busy} onClick={() => setChoosing(false)}>
              취소
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
