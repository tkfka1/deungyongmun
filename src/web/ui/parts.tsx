import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';

/** 실패를 알리는 배너. 사용자가 닫을 수 있다. */
export function ErrorBanner({ message, onClose, title }: { message: string; onClose?: () => void; title?: string }) {
  return (
    <div className="hk-banner hk-banner--danger" role="alert">
      <Icon name="alert" />
      <div className="hk-banner__body">
        {title && <p className="hk-banner__title">{title}</p>}
        <p>{message}</p>
      </div>
      {onClose && (
        <button className="hk-btn hk-btn--icon hk-btn--sm dym-banner-close" type="button" aria-label="알림 닫기" onClick={onClose}>
          <Icon name="x" small />
        </button>
      )}
    </div>
  );
}

export function Banner({
  tone,
  title,
  children,
  actions,
}: {
  tone: 'info' | 'warning' | 'success';
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className={`hk-banner hk-banner--${tone}`}>
      <Icon name={tone === 'warning' ? 'alert' : tone === 'success' ? 'check' : 'info'} />
      <div className="hk-banner__body">
        <p className="hk-banner__title">{title}</p>
        {children}
        {actions && <div className="hk-cluster dym-banner-actions">{actions}</div>}
      </div>
    </div>
  );
}

/** A4 폭(794px)의 이력서 HTML. 화면이 좁으면 비율을 유지한 채 줄여서 보여 준다. */
const PAGE_WIDTH = 794;

export function ResumePaper({
  html,
  title,
  sandbox,
  onLoad,
}: {
  html: string;
  title: string;
  sandbox?: string;
  onLoad?: (doc: Document) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [scale, setScale] = useState(1);
  const [height, setHeight] = useState(1123);
  const observer = useRef<ResizeObserver | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const w = entry?.contentRect.width ?? PAGE_WIDTH;
      setScale(Math.min(1, w / PAGE_WIDTH));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => () => observer.current?.disconnect(), []);

  const handleLoad = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    const measure = () => setHeight(Math.max(1123, doc.documentElement.scrollHeight));
    observer.current?.disconnect();
    observer.current = new ResizeObserver(measure);
    observer.current.observe(doc.body);
    doc.fonts?.ready.then(measure);
    onLoad?.(doc);
    measure();
  }, [onLoad]);

  return (
    <div className="dym-paper" ref={wrap} style={{ height: height * scale }}>
      <iframe
        ref={frame}
        className="dym-paper__frame"
        title={title}
        srcDoc={html}
        sandbox={sandbox}
        onLoad={handleLoad}
        style={{ width: PAGE_WIDTH, height, transform: scale < 1 ? `scale(${scale})` : undefined }}
      />
    </div>
  );
}
