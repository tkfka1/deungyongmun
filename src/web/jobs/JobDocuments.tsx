import { useId, useState, type FormEvent } from 'react';
import { api, type ResumeSummary } from '../api';
import { useDialogs } from '../ui/dialogs';
import { toast } from '../ui/hk';
import { Icon } from '../ui/Icon';
import { ErrorBanner } from '../ui/parts';
import { href } from '../ui/route';
import { errorMessage, jobsApi, type JobDocumentsState } from './api';

interface Props extends Pick<JobDocumentsState, 'documents' | 'tailoredResumeId'> {
  jobId: string;
  onOpen: (documentId: string) => void;
  onChange: (state: JobDocumentsState) => void;
}

export function JobDocuments({ jobId, documents, tailoredResumeId, onOpen, onChange }: Props) {
  const dialogs = useDialogs();
  const titleId = useId();
  const selectId = useId();
  const [choosing, setChoosing] = useState(false);
  const [available, setAvailable] = useState<ResumeSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [primary, setPrimary] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
        {!choosing && (
          <button className="hk-btn hk-btn--sm" type="button" onClick={() => void openPicker()} disabled={busy}>
            <Icon name="plus" small /> 문서 연결
          </button>
        )}
      </div>
      {error && <ErrorBanner message={error} onClose={() => setError(null)} />}
      {documents.length === 0 && !choosing && <p className="hk-text-ui hk-text-muted dym-job-detail__description">아직 연결된 지원 서류가 없습니다.</p>}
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
            </li>
          ))}
        </ul>
      )}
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
