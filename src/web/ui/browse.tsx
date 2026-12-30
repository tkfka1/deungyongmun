// 넷플릭스식 부품: 가로로 넘기는 카드 줄, 이력서 종이 썸네일.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { renderResumeHtml } from '../../shared/render.js';
import type { Resume, TemplateId } from '../../shared/resume.js';
import { Icon } from './Icon';

/** 제목이 있는 가로 줄. 카드는 <li>로 넘긴다. 마우스가 있으면 좌우 화살표로 한 화면씩 넘긴다. */
export function Row({
  id,
  title,
  label,
  more,
  children,
  externalHeading,
}: {
  externalHeading?: boolean;
  label?: string;
  id: string;
  title: string;
  more?: ReactNode;
  children: ReactNode;
}) {
  const track = useRef<HTMLUListElement>(null);
  const [edge, setEdge] = useState({ start: true, end: false });

  const update = () => {
    const el = track.current;
    if (!el) return;
    const start = el.scrollLeft <= 4;
    const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
    setEdge((previous) => (previous.start === start && previous.end === end ? previous : { start, end }));
  };

  useEffect(() => {
    update();
    const el = track.current;
    if (!el) return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    const items = new MutationObserver(update);
    items.observe(el, { childList: true });
    return () => {
      items.disconnect();
      ro.disconnect();
    };
  }, []);

  const page = (dir: 1 | -1) => {
    const el = track.current;
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: reduce ? 'auto' : 'smooth' });
  };

  return (
    <section className="dym-row" aria-labelledby={`${id}-title`}>
      {!externalHeading && (
        <div className="dym-row__head">
          <h2 id={`${id}-title`}>{title}</h2>
          {more}
        </div>
      )}
      <div className="dym-row__wrap">
        {!edge.start && (
          <button className="dym-row__arrow dym-row__arrow--prev" type="button" aria-label={`${title} 앞으로`} onClick={() => page(-1)}>
            <Icon name="chevron-left" />
          </button>
        )}
        <ul aria-label={label ?? title} className="dym-row__track" ref={track} onScroll={update}>
          {children}
        </ul>
        {!edge.end && (
          <button className="dym-row__arrow dym-row__arrow--next" type="button" aria-label={`${title} 더 보기`} onClick={() => page(1)}>
            <Icon name="chevron-right" />
          </button>
        )}
      </div>
    </section>
  );
}

const PAGE_WIDTH = 794;

/** 이력서 첫 쪽을 작게 그린 썸네일. 스크립트 없는 iframe이라 클릭은 바깥 카드가 받는다. */
export function PaperThumb({ data, template }: { data: Resume; template?: TemplateId }) {
  const html = useMemo(() => renderResumeHtml(data, { fontBase: '/fonts/', template }), [data, template]);
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.3);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setScale((e?.contentRect.width ?? 240) / PAGE_WIDTH));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="dym-thumb" ref={box} aria-hidden="true">
      <iframe
        title="이력서 썸네일"
        tabIndex={-1}
        srcDoc={html}
        sandbox="allow-same-origin"
        style={{ width: PAGE_WIDTH, height: 1123, transform: `scale(${scale})` }}
      />
    </div>
  );
}

/** 적합도 표시: 넷플릭스의 「98% 일치」처럼 */
export function Match({ score }: { score: number | null }) {
  if (score === null) return <span className="dym-match dym-match--low">적합도 미계산</span>;
  const tone = score >= 70 ? '' : score >= 40 ? ' dym-match--mid' : ' dym-match--low';
  return <span className={`dym-match${tone}`}>{score}% 일치</span>;
}
