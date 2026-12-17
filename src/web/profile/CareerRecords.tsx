import { useRef, useState } from 'react';
import type { CareerGraph, SavedCareerItem } from '../../shared/career.js';
import { careerPeriod, periodLabel } from '../../shared/careerDates.js';
import { Icon } from '../ui/Icon';

interface Props {
  graph: CareerGraph;
  today: string;
  onEdit: (item: SavedCareerItem) => void;
}

function renewal(end: string, today: string) {
  if (!end) return '';
  // 연도나 월까지만 아는 경우 그 기간의 마지막 날을 기준으로 확인을 안내한다.
  const [year, month, day] = end.split('-').map(Number);
  const last = day ? Date.parse(end) : Date.UTC(year!, month ?? 12, 0);
  const days = (last - Date.parse(today)) / 86_400_000;
  return days < 0 ? '만료일 경과' : days <= 90 ? '90일 이내 만료' : '';
}

function datesFor(item: SavedCareerItem, today: string) {
  const period = careerPeriod(item);
  const { start, end, ongoing } = period ?? { start: '', end: '', ongoing: false };
  const cert = item.kind === 'certifications';
  const key = start || end;
  const label =
    cert && key
      ? [start && `${start.replaceAll('-', '.')} 취득`, end && `${end.replaceAll('-', '.')} 만료`].filter(Boolean).join(' · ')
      : period
        ? periodLabel(period)
        : '';
  return { key, ongoing, label, reminder: cert ? renewal(end, today) : '' };
}

function Detail({ item }: { item: SavedCareerItem }) {
  const [open, setOpen] = useState(false);
  const lines = item.detail.split('\n');
  const long = lines.length > 2 || item.detail.length > 125;
  return (
    <>
      {item.comment && <p className="dym-career-comment">코멘트 · {item.comment}</p>}
      {item.detail && <p className="dym-career-detail">{long && !open ? `${lines.slice(0, 2).join('\n').slice(0, 125).trimEnd()}…` : item.detail}</p>}
      {long && (
        <button
          type="button"
          className="hk-btn hk-btn--ghost hk-btn--sm dym-career-more"
          aria-expanded={open}
          aria-label={item.name + (open ? ' 내용 접기' : ' 내용 더 보기')}
          onClick={() => setOpen(!open)}
        >
          {open ? '접기' : '더 보기'}
          <Icon name={open ? 'chevron-up' : 'chevron-down'} small />
        </button>
      )}
    </>
  );
}

export function CareerRecords({ graph, today, onEdit }: Props) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [timeline, setTimeline] = useState(false);
  const [renewalsOnly, setRenewalsOnly] = useState(false);
  const [focus, setFocus] = useState<string[]>([]);
  const top = useRef<HTMLDivElement>(null);
  const byId = new Map(graph.items.map((item) => [item.id, item]));
  const current = byId.get(focus.at(-1) ?? '');
  const neighbors = new Map<string, Map<string, string[]>>();
  function connect(from: string, to: string, label: string) {
    if (!neighbors.has(from)) neighbors.set(from, new Map());
    const targets = neighbors.get(from)!;
    targets.set(to, [...(targets.get(to) ?? []), label]);
  }
  for (const l of graph.links) {
    connect(l.from, l.to, l.label);
    connect(l.to, l.from, l.label);
  }
  const order = new Map(graph.categories.map((c, i) => [c.id, i]));
  const words = search.trim().normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
  const all = graph.items.map((item) => ({ item, ...datesFor(item, today) }));
  const due = all.filter((row) => row.reminder).length;
  const rows = all.filter(({ item, label, reminder }) => {
    if (current && !neighbors.get(current.id)?.has(item.id)) return false;
    if (category && item.categoryId !== category) return false;
    if (renewalsOnly && !reminder) return false;
    if (!words.length) return true;
    const haystack = [item.name, item.categoryName, item.detail, item.comment, label, reminder].join(' ').normalize('NFKC').toLowerCase();
    return words.every((w) => haystack.includes(w));
  });
  rows.sort((a, b) => {
    const group = timeline ? 0 : (order.get(a.item.categoryId) ?? 0) - (order.get(b.item.categoryId) ?? 0);
    return group || (timeline ? 0 : Number(b.ongoing) - Number(a.ongoing)) || b.key.localeCompare(a.key) || a.item.name.localeCompare(b.item.name, 'ko');
  });
  function reset() {
    setSearch('');
    setCategory('');
    setRenewalsOnly(false);
  }
  function navigate(ids: string[]) {
    reset();
    setFocus(ids);
    requestAnimationFrame(() => {
      top.current?.focus({ preventScroll: true });
      top.current?.scrollIntoView({ block: 'start' });
    });
  }
  return (
    <>
      <div className="dym-career-tools" ref={top} tabIndex={-1}>
        <div className="hk-field">
          <label className="hk-label" htmlFor="career-search">
            기록 검색
          </label>
          <input
            id="career-search"
            className="hk-input"
            placeholder="이름, 내용, 메모"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="hk-field">
          <label className="hk-label" htmlFor="career-category-filter">
            분류
          </label>
          <div className="hk-select">
            <select
              id="career-category-filter"
              value={category}
              onChange={(e) => {
                setCategory(e.target.value);
                setRenewalsOnly(false);
              }}
            >
              <option value="">모든 분류</option>
              {graph.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      <div className="hk-cluster dym-career-views">
        <div className="hk-cluster" role="group" aria-label="기록 보기">
          <button className="hk-btn hk-btn--sm" type="button" aria-pressed={!timeline} onClick={() => setTimeline(false)}>
            목록
          </button>
          <button className="hk-btn hk-btn--sm" type="button" aria-pressed={timeline} onClick={() => setTimeline(true)}>
            타임라인
          </button>
        </div>
        {(due > 0 || renewalsOnly) && (
          <button
            className="hk-btn hk-btn--ghost hk-btn--sm dym-career-renew"
            type="button"
            aria-pressed={renewalsOnly}
            onClick={() => {
              reset();
              setFocus([]);
              setRenewalsOnly(!renewalsOnly);
            }}
          >
            <Icon name="alert" small />
            갱신 확인 {due}건
          </button>
        )}
        <span className="hk-text-ui hk-text-muted" aria-live="polite">
          {rows.length ? `기록 ${rows.length}건` : '검색 조건에 맞는 기록이 없습니다.'}
        </span>
        {(search || category || renewalsOnly) && (
          <button type="button" className="hk-btn hk-btn--sm hk-btn--ghost" onClick={reset}>
            조건 지우기
          </button>
        )}
      </div>
      {renewalsOnly && <p className="hk-help">기록된 만료일이 지났거나 90일 이내인 자격입니다. 갱신했다면 만료일을 수정하세요.</p>}
      {timeline && <p className="hk-help">시작일 기준 최신순입니다. 시작일이 없으면 종료일을 사용합니다.</p>}
      {current && (
        <div className="hk-cluster dym-career-scope">
          <button type="button" className="hk-btn hk-btn--sm" onClick={() => navigate(focus.slice(0, -1))}>
            <Icon name="chevron-left" small />
            이전
          </button>
          <strong>{current.name}에 연결된 기록</strong>
          <button type="button" className="hk-btn hk-btn--ghost hk-btn--sm" onClick={() => navigate([])}>
            전체 보기
          </button>
        </div>
      )}
      <ul className={timeline ? 'dym-career-items dym-career-timeline' : 'dym-career-items'}>
        {rows.map(({ item, key, label, reminder }, i) => {
          const year = key.slice(0, 4);
          const linked = neighbors.get(item.id);
          const first = linked?.entries().next().value;
          const single =
            first && linked?.size === 1 && !current && first[1].length === 1 && graph.links.some((l) => l.from === item.id && l.to === first[0])
              ? `${first[1][0]} · ${byId.get(first[0])?.name}`
              : '';
          const relation = current && graph.links.filter((l) => (l.from === current.id && l.to === item.id) || (l.from === item.id && l.to === current.id));
          return (
            <li key={item.id}>
              {timeline && (i === 0 || year !== rows[i - 1]!.key.slice(0, 4)) && <h3>{year ? `${year}년` : '날짜 미입력'}</h3>}
              <div className="dym-career-row">
                <div className="dym-career-meta">
                  <span className="hk-badge">{item.categoryName}</span>
                  {label && <span>{label}</span>}
                  {reminder && <span className="hk-badge hk-badge--warning">{reminder}</span>}
                </div>
                <div className="dym-career-body">
                  <button type="button" className="hk-btn hk-btn--ghost dym-career-name" onClick={() => onEdit(item)}>
                    {item.name}
                    <Icon name="pencil" small />
                  </button>
                  {relation?.map((l) => (
                    <p className="dym-career-link" key={JSON.stringify(l)}>
                      {byId.get(l.from)?.name} → {l.label} → {byId.get(l.to)?.name}
                    </p>
                  ))}
                  <Detail item={item} />
                  {first && linked && (
                    <button
                      type="button"
                      className="hk-btn hk-btn--sm hk-btn--ghost dym-career-link"
                      aria-label={[`${item.name} 연결 기록 ${linked.size}건`, single].filter(Boolean).join(' ')}
                      onClick={() => navigate(focus.includes(item.id) ? focus.slice(0, focus.indexOf(item.id) + 1) : [...focus, item.id])}
                    >
                      <span>{single || `연결 기록 ${linked.size}건`}</span>
                      <Icon name="chevron-right" small />
                    </button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
