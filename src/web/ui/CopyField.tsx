import { useId, useRef, useState } from 'react';
import { toast } from './hk';

export function CopyField({
  label,
  value,
  action,
  copied,
  multiline = false,
}: {
  label: string;
  value: string;
  action: string;
  copied: string;
  multiline?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [needsCopy, setNeedsCopy] = useState(false);

  async function copy() {
    setNeedsCopy(false);
    if (navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(value);
        toast(copied);
        return;
      } catch {
        // 내부망 HTTP에서는 브라우저 클립보드를 사용할 수 없는 경우도 있습니다.
      }
    }
    const field = multiline ? textarea.current : input.current;
    field?.focus();
    field?.select();
    if (document.execCommand('copy')) toast(copied);
    else setNeedsCopy(true);
  }

  return (
    <div className="hk-field">
      <label className="hk-label" htmlFor={id}>
        {label}
      </label>
      <div className={`dym-connection-copy${multiline ? ' dym-connection-copy--multiline' : ''}`}>
        {multiline ? (
          <textarea id={id} ref={textarea} className="hk-textarea" rows={3} value={value} readOnly spellCheck={false} />
        ) : (
          <input id={id} ref={input} className="hk-input" value={value} readOnly autoComplete="off" spellCheck={false} />
        )}
        <button className="hk-btn" type="button" onClick={() => void copy()}>
          {action}
        </button>
      </div>
      {needsCopy && (
        <p className="hk-help" role="status">
          선택한 값을 직접 복사해 주세요.
        </p>
      )}
    </div>
  );
}
