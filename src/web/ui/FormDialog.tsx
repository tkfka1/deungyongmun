// 입력 폼이 들어가는 대화상자. 제출은 onSubmit이 처리하고, 실패하면 열린 채로 오류를 보여 준다.
import { useEffect, useId, useRef, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import { withHk } from './hk';

interface Props {
  open: boolean;
  title: string;
  /** 대화상자를 닫을 때 (취소, Esc, 바깥 누르기, 제출 성공 뒤) */
  onClose: () => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  submitLabel: string;
  secondarySubmitLabel?: string;
  busy?: boolean;
  error?: string | null;
  children: ReactNode;
}

export function FormDialog({ open, title, onClose, onSubmit, submitLabel, secondarySubmitLabel, busy, error, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) withHk((hk) => hk.openDialog(d));
    if (!open && d.open) d.close();
  }, [open]);

  if (!open) return null;
  return createPortal(
    <dialog className="hk-dialog" ref={ref} aria-labelledby={`${id}-title`} onClose={onClose}>
      <form
        noValidate={false}
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) onSubmit(e);
        }}
      >
        <div className="hk-dialog__header">
          <h2 className="hk-dialog__title" id={`${id}-title`}>
            {title}
          </h2>
          <button className="hk-btn hk-btn--icon" type="button" aria-label="닫기" onClick={() => ref.current?.close()}>
            <Icon name="x" />
          </button>
        </div>
        <div className="hk-dialog__body">
          {error && (
            <div className="hk-banner hk-banner--danger" role="alert">
              <Icon name="alert" />
              <div className="hk-banner__body">
                <p>{error}</p>
              </div>
            </div>
          )}
          {children}
        </div>
        <div className="hk-dialog__footer">
          <button className="hk-btn" type="button" onClick={() => ref.current?.close()}>
            취소
          </button>
          <button className="hk-btn hk-btn--primary" type="submit" aria-busy={busy || undefined}>
            {submitLabel}
          </button>
          {secondarySubmitLabel && (
            <button className="hk-btn" type="submit" value="secondary" disabled={busy}>
              {secondarySubmitLabel}
            </button>
          )}
        </div>
      </form>
    </dialog>,
    document.body,
  );
}
