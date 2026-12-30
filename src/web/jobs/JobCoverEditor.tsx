import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import type { JobCover, JobPosting } from '../../shared/job.js';
import { useDialogs } from '../ui/dialogs';
import { toast, withHk } from '../ui/hk';
import { Icon } from '../ui/Icon';
import { ErrorBanner } from '../ui/parts';
import { coverUrl, errorMessage, jobsApi, JobsApiError, type JobCoverInput } from './api';
import { encodeJobCapture } from './jobCapture';
import './cover-editor.css';

const kinds = { posting: '공고 캡처', company: '회사 이미지' };

export function useCoverDraft() {
  const [image, setImage] = useState<JobCoverInput>();
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);

  const clear = useCallback(() => {
    sequence.current++;
    setProcessing(false);
    setImage(undefined);
    setError('');
  }, []);

  const select = useCallback(async (file: File) => {
    const id = ++sequence.current;
    setError('');
    setImage(undefined);
    setProcessing(true);
    try {
      const encoded = await encodeJobCapture(file, 'cover');
      if (sequence.current === id) setImage({ ...encoded, kind: 'posting' });
    } catch (err) {
      if (sequence.current === id) setError(errorMessage(err));
    } finally {
      if (sequence.current === id) setProcessing(false);
    }
  }, []);

  return { image, setImage, processing, error, clear, select };
}

function ImagePreview({ src, label }: { src: string; label: string }) {
  const [full, setFull] = useState(false);
  const [failed, setFailed] = useState(false);
  if (failed) return <p role="alert">이미지를 열 수 없습니다. 공고를 다시 열어 확인하세요.</p>;
  return (
    <button
      className="dym-cover-preview"
      type="button"
      aria-label={full ? '화면 너비에 맞추기' : '이미지 확대'}
      aria-pressed={full}
      onClick={() => setFull(!full)}
    >
      <img src={src} alt={label} onError={() => setFailed(true)} />
    </button>
  );
}

export function CoverPicker({ draft, disabled, existing }: { draft: ReturnType<typeof useCoverDraft>; disabled: boolean; existing?: JobCover }) {
  const input = useRef<HTMLInputElement>(null);
  const { select, image, setImage, error, processing, clear } = draft;
  const hint = useId();

  // 파일 선택 버튼 외에도 같은 대화상자 안의 어느 입력칸에서든 캡처를 붙여 넣을 수 있다.
  useEffect(() => {
    const dialog = input.current?.closest('dialog');
    if (!dialog || disabled) return;
    function paste(event: ClipboardEvent) {
      const file = Array.from(event.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'));
      if (!file) return;
      event.preventDefault();
      void select(file);
    }
    dialog.addEventListener('paste', paste);
    return () => dialog.removeEventListener('paste', paste);
  }, [disabled, select]);

  return (
    <div className="dym-cover-picker">
      <div className="hk-cluster">
        <button type="button" className="hk-btn hk-btn--sm" disabled={disabled || processing} aria-describedby={hint} onClick={() => input.current?.click()}>
          <Icon name="upload" small />
          {existing || image ? '이미지 교체' : '이미지 추가'}
        </button>
        <input
          hidden
          ref={input}
          aria-label="공고 이미지 파일"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          disabled={disabled}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void select(file);
            e.target.value = '';
          }}
        />
        {image && (
          <button type="button" className="hk-btn hk-btn--ghost hk-btn--sm" disabled={disabled} onClick={clear}>
            선택 취소
          </button>
        )}
        <span id={hint} className="hk-help" role="status">
          {processing ? '이미지를 준비하고 있습니다.' : '공고 캡처나 회사 사진을 붙여 넣어도 됩니다.'}
        </span>
      </div>
      {error && <ErrorBanner message={error} onClose={clear} />}
      {image && (
        <>
          <div className="dym-cover-fields">
            <label className="hk-field">
              <span className="hk-label">이미지 종류</span>
              <span className="hk-select">
                <select disabled={disabled} value={image.kind} onChange={(e) => setImage({ ...image, kind: e.target.value as JobCover['kind'] })}>
                  <option value="posting">{kinds.posting}</option>
                  <option value="company">{kinds.company}</option>
                </select>
              </span>
            </label>
            <label className="hk-field">
              <span className="hk-label">
                이미지 출처 <span className="hk-label__optional">(선택)</span>
              </span>
              <input
                type="url"
                className="hk-input"
                placeholder="https://"
                pattern="https://.+"
                title="HTTPS 주소를 입력하세요."
                maxLength={2000}
                disabled={disabled}
                value={image.sourceUrl ?? ''}
                onChange={(e) => setImage({ ...image, sourceUrl: e.target.value || undefined })}
              />
            </label>
          </div>
          <p className="hk-help">
            {image.kind === 'company'
              ? '회사명이 같고 이미지가 없는 다른 공고에도 이 사진이 표시됩니다.'
              : existing?.kind === 'company'
                ? '이 공고에만 표시되며 다른 공고에서도 기존 회사 사진이 사라집니다.'
                : '이 공고에만 표시됩니다.'}{' '}
            개인정보가 보이는지 확인하세요.
          </p>
          <ImagePreview src={`data:${image.mimeType};base64,${image.data}`} label={`${kinds[image.kind]} 미리보기`} />
        </>
      )}
    </div>
  );
}

type Props = {
  profileId: string;
  job: JobPosting;
  disabled: boolean;
  onChange: (cover: JobCover | undefined, companyCover?: JobPosting['companyCover']) => void;
};

export function JobCoverEditor({ profileId, job, disabled, onChange }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const title = useId();
  const dialogs = useDialogs();
  const draft = useCoverDraft();
  const { cover, companyCover, id } = job;
  const displayed = cover ?? companyCover;

  useEffect(() => {
    if (open)
      withHk((hk) => {
        if (dialog.current) hk.openDialog(dialog.current);
      });
  }, [open]);

  async function change(image?: JobCoverInput) {
    if (pending) return;
    if (!image) {
      if (!cover) return;
      const body =
        cover.kind === 'company'
          ? '이 사진을 함께 쓰는 다른 공고에서도 사진이 삭제됩니다. 공고 내용과 지원 서류는 유지됩니다.'
          : '공고 내용과 지원 서류는 그대로 유지됩니다.';
      if (!(await dialogs.confirm({ title: '공고 이미지를 삭제할까요?', body, action: '삭제', danger: true }))) return;
    }
    setPending(true);
    setError('');
    try {
      if (image) {
        onChange(await jobsApi.saveCover(profileId, id, image, cover?.revision));
      } else if (cover) {
        await jobsApi.removeCover(profileId, id, cover.revision);
        // 직접 등록한 이미지를 삭제하면 다른 공고의 회사 사진이 다시 표시될 수 있다.
        const latest = await jobsApi.get(id).catch(() => null);
        onChange(latest?.cover, latest?.companyCover);
      }
      dialog.current?.close();
      toast(image ? '공고 이미지를 저장했습니다.' : '공고 이미지를 삭제했습니다.');
    } catch (err) {
      if (err instanceof JobsApiError && (err.status === 409 || err.status === 404)) {
        const latest = await jobsApi.get(id).catch(() => null);
        if (latest) {
          onChange(latest.cover, latest.companyCover);
          dialog.current?.close();
          toast('이미지가 변경됐습니다. 최신 이미지를 확인하고 다시 시도하세요.');
          return;
        }
      }
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (draft.image) void change(draft.image);
  }

  return (
    <>
      <button type="button" aria-haspopup="dialog" disabled={disabled || pending} className="hk-btn hk-btn--sm" onClick={() => setOpen(true)}>
        {displayed ? '이미지 보기' : '이미지 추가'}
      </button>
      {open &&
        createPortal(
          <dialog
            ref={dialog}
            className="hk-dialog dym-cover-dialog"
            aria-labelledby={title}
            onCancel={(event) => event.stopPropagation()}
            onClose={(event) => {
              event.stopPropagation();
              setOpen(false);
              draft.clear();
              setError('');
            }}
          >
            <form onSubmit={save}>
              <div className="hk-dialog__header">
                <h2 id={title} className="hk-dialog__title">
                  공고 이미지
                </h2>
                <button type="button" className="hk-btn hk-btn--icon" aria-label="닫기" onClick={() => dialog.current?.close()}>
                  <Icon name="x" />
                </button>
              </div>
              <div className="hk-dialog__body">
                {error && <ErrorBanner message={error} onClose={() => setError('')} />}
                <CoverPicker draft={draft} existing={cover} disabled={pending} />
                {displayed && !draft.image && (
                  <>
                    <div className="hk-cluster dym-cover-caption">
                      <span>{kinds[displayed.kind]}</span>
                      {displayed.sourceUrl && (
                        <a href={displayed.sourceUrl} target="_blank" rel="noreferrer">
                          이미지 출처 <Icon name="external" small />
                        </a>
                      )}
                      {cover && (
                        <button className="hk-btn hk-btn--ghost hk-btn--sm" type="button" disabled={pending || draft.processing} onClick={() => void change()}>
                          <Icon name="trash" small />
                          이미지 삭제
                        </button>
                      )}
                    </div>
                    {!cover && <p className="hk-help">같은 회사의 다른 공고에 등록한 사진입니다. 이 공고에 쓸 이미지를 따로 추가할 수 있습니다.</p>}
                    <ImagePreview
                      src={coverUrl(companyCover?.jobId ?? id, displayed.revision, 'full')}
                      label={`${job.company} ${job.title} ${kinds[displayed.kind]}`}
                    />
                  </>
                )}
              </div>
              {draft.image && (
                <div className="hk-dialog__footer">
                  <button className="hk-btn" type="button" disabled={pending} onClick={() => dialog.current?.close()}>
                    취소
                  </button>
                  <button className="hk-btn hk-btn--primary" type="submit" disabled={pending} aria-busy={pending || undefined}>
                    이미지 저장
                  </button>
                </div>
              )}
            </form>
          </dialog>,
          document.body,
        )}
    </>
  );
}
