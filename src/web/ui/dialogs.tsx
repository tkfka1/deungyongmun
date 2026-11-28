// window.confirm / window.prompt 대신 쓰는 hkaiservice 대화상자.
// <dialog>는 셸 바깥, body 바로 아래에 둔다 (docs/components/overlays.md).
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import { withHk } from './hk';

export interface ConfirmOptions {
  title: string;
  body?: string;
  /** 실행 버튼 문구. 동작을 그대로 적는다 (예: 「삭제」). */
  action: string;
  danger?: boolean;
}

export interface PromptOptions {
  title: string;
  body?: string;
  label: string;
  initial?: string;
  action: string;
}

type Request =
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (ok: boolean) => void }
  | { kind: 'prompt'; opts: PromptOptions; resolve: (value: string | null) => void };

interface Dialogs {
  confirm(opts: ConfirmOptions): Promise<boolean>;
  prompt(opts: PromptOptions): Promise<string | null>;
}

const Ctx = createContext<Dialogs | null>(null);

export function useDialogs(): Dialogs {
  const v = useContext(Ctx);
  if (!v) throw new Error('DialogProvider가 필요합니다.');
  return v;
}

export function DialogProvider({ children }: { children: ReactNode }) {
  const [req, setReq] = useState<Request | null>(null);
  const [value, setValue] = useState('');
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();

  const api = useRef<Dialogs>({
    confirm: (opts) => new Promise((resolve) => setReq({ kind: 'confirm', opts, resolve })),
    prompt: (opts) =>
      new Promise((resolve) => {
        setValue(opts.initial ?? '');
        setReq({ kind: 'prompt', opts, resolve });
      }),
  }).current;

  useEffect(() => {
    const d = ref.current;
    if (req && d && !d.open) withHk((hk) => hk.openDialog(d));
  }, [req]);

  const onClose = useCallback(() => {
    const d = ref.current;
    if (!req || !d) return;
    const ok = d.returnValue === 'ok';
    if (req.kind === 'confirm') req.resolve(ok);
    else req.resolve(ok && value.trim() ? value.trim() : null);
    d.returnValue = '';
    setReq(null);
  }, [req, value]);

  const titleId = `${id}-title`;
  const descId = `${id}-desc`;

  return (
    <Ctx.Provider value={api}>
      {children}
      {req &&
        createPortal(
          <dialog className="hk-dialog" ref={ref} aria-labelledby={titleId} aria-describedby={req.opts.body ? descId : undefined} onClose={onClose}>
            <form method="dialog">
              <div className="hk-dialog__header">
                <h2 className="hk-dialog__title" id={titleId}>
                  {req.opts.title}
                </h2>
                {req.kind === 'prompt' && (
                  <button type="submit" className="hk-btn hk-btn--icon" value="cancel" formNoValidate aria-label="닫기">
                    <Icon name="x" />
                  </button>
                )}
              </div>
              <div className="hk-dialog__body">
                {req.opts.body && (
                  <p id={descId} className="dym-pre">
                    {req.opts.body}
                  </p>
                )}
                {req.kind === 'prompt' && (
                  <div className="hk-field">
                    <label className="hk-label" htmlFor={`${id}-input`}>
                      {req.opts.label}
                    </label>
                    <textarea className="hk-textarea" id={`${id}-input`} autoFocus value={value} onChange={(e) => setValue(e.target.value)} />
                  </div>
                )}
              </div>
              <div className="hk-dialog__footer">
                <button type="submit" className="hk-btn" value="cancel" formNoValidate autoFocus={req.kind === 'confirm'}>
                  취소
                </button>
                <button
                  type="submit"
                  className={`hk-btn ${req.kind === 'confirm' && req.opts.danger ? 'hk-btn--danger' : 'hk-btn--primary'}`}
                  value="ok"
                  disabled={req.kind === 'prompt' && !value.trim()}
                >
                  {req.opts.action}
                </button>
              </div>
            </form>
          </dialog>,
          document.body,
        )}
    </Ctx.Provider>
  );
}
