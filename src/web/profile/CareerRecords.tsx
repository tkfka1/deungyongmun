import { useRef, useState } from 'react';
import type { CareerGraph, SavedCareerItem } from '../../shared/career.js';
import { careerPeriod, periodLabel, renewal } from '../../shared/careerDates.js';
import { Icon } from '../ui/Icon';

interface Props {
  graph: CareerGraph;
  today: string;
  onAdd: (categoryId?: string) => void;
  onManage: () => void;
  busy: boolean;
  onEdit: (item: SavedCareerItem) => void;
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

function Detail({ item, period, expanded = false }: { item: SavedCareerItem; period: string; expanded?: boolean }) {
  const [open, setOpen] = useState(false);
  const lines = item.detail.split('\n');
  if (period && lines[0]?.trim() === period) lines.shift();
  const detail = lines.join('\n');
  const long = lines.length > 2 || detail.length > 125;
  return (
    <>
      {item.comment && <p className="dym-career-comment">코멘트 · {item.comment}</p>}
      {detail && <p className="dym-career-detail">{long && !open && !expanded ? `${lines.slice(0, 2).join('\n').slice(0, 125).trimEnd()}…` : detail}</p>}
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

const specs = new Set(['education', 'skills', 'certifications']);

export function CareerRecords({ graph, today, onEdit, onManage, onAdd, busy }: Props) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [timeline, setTimeline] = useState(false);
  const [review, setReview] = useState<'due' | 'unlinked' | ''>('');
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
  const unlinked = new Set(graph.items.filter((item) => item.kind === 'projects' && !neighbors.has(item.id)).map((item) => item.id));
  const counts = new Map<string, number>();
  for (const item of graph.items) counts.set(item.categoryId, (counts.get(item.categoryId) ?? 0) + 1);
  const filters = [
    { id: '', name: '전체', count: all.length, nested: false },
    ...graph.categories.flatMap((c) => {
      const row = { id: c.id, name: c.name, count: counts.get(c.id) ?? 0, nested: specs.has(c.kind) };
      if (c.id !== 'skills') return [row];
      return [{ id: ':specs', name: '스펙', count: graph.items.filter((item) => specs.has(item.kind)).length, nested: false }, row];
    }),
  ];
  const selected = graph.categories.find((c) => c.id === category);
  const rows = all.filter(({ item, label, reminder }) => {
    if (current && !neighbors.get(current.id)?.has(item.id)) return false;
    if (category === ':specs' ? !specs.has(item.kind) : category && item.categoryId !== category) return false;
    if (review === 'due' && !reminder) return false;
    if (review === 'unlinked' && !unlinked.has(item.id)) return false;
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
    setReview('');
    setFocus([]);
  }
  function navigate(ids: string[]) {
    setFocus(ids);
    requestAnimationFrame(() => {
      top.current?.focus({ preventScroll: true });
      top.current?.scrollIntoView({ block: 'start' });
    });
  }
  function choose(id: string) {
    setCategory(id);
    setReview('');
    setFocus([]);
    if (top.current && top.current.getBoundingClientRect().top < 0) top.current.scrollIntoView({ block: 'start' });
  }
  function toggleCheck(value: 'due' | 'unlinked') {
    reset();
    setFocus([]);
    setReview(review === value ? '' : value);
  }
  const overview = [
    { id: 'experience', label: '경력 요약', note: '회사와 역할', count: counts.get('experience') ?? 0 },
    { id: 'projects', label: '프로젝트 요약', note: '성과와 작업', count: counts.get('projects') ?? 0 },
    { id: ':specs', label: '스펙 요약', note: '기술·학력·자격증', count: graph.items.filter((item) => specs.has(item.kind)).length },
  ];
  const specLinks = graph.categories
    .filter((entry) => specs.has(entry.kind))
    .map((entry) => ({ id: entry.id, label: entry.name, count: counts.get(entry.id) ?? 0 }));
  const recent = all
    .filter(({ item }) => item.kind === 'experience' || item.kind === 'projects')
    .sort((a, b) => b.key.localeCompare(a.key))
    .slice(0, 3);
  return (
    <section className="dym-portfolio-records" aria-label="저장한 기록">
      <section className="dym-portfolio-overview" aria-label="포트폴리오 요약">
        <div className="dym-portfolio-overview__head">
          <div>
            <h2>내 경력 한눈에 보기</h2>
            <p>경력, 프로젝트, 스펙을 선택하면 해당 기록만 바로 확인합니다.</p>
          </div>
          <span className="hk-text-ui hk-text-muted">전체 {all.length}건</span>
        </div>
        <div className="dym-portfolio-overview__cards">
          {overview.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className="dym-portfolio-overview__card"
              aria-pressed={!review && !current && category === entry.id}
              onClick={() => choose(entry.id)}
            >
              <strong>{entry.label}</strong>
              <span>{entry.count}건</span>
              <small>{entry.note}</small>
            </button>
          ))}
        </div>
        {specLinks.length > 0 && (
          <div className="dym-portfolio-overview__spec-links" role="group" aria-label="스펙 세부 분류">
            <span>스펙 구성</span>
            {specLinks.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className="hk-btn hk-btn--ghost hk-btn--sm"
                aria-pressed={!review && !current && category === entry.id}
                onClick={() => choose(entry.id)}
              >
                <span className="hk-visually-hidden">스펙 구성 </span>
                {entry.label} <span>{entry.count}건</span>
              </button>
            ))}
          </div>
        )}
        {recent.length > 0 && (
          <div className="dym-portfolio-overview__recent">
            <strong>최근 경력·프로젝트</strong>
            {recent.map(({ item, label }) => (
              <button key={item.id} type="button" onClick={() => onEdit(item)}>
                <span className="hk-visually-hidden">최근 기록 </span>
                <span>{item.name}</span>
                {label && <small>{label}</small>}
              </button>
            ))}
          </div>
        )}
      </section>
      <div className="dym-portfolio-side">
        <div className="hk-cluster dym-portfolio-groups">
          <span>분류</span>
          <button type="button" className="hk-btn hk-btn--sm hk-btn--ghost" disabled={busy} onClick={onManage}>
            <Icon name="settings" small /> 분류 관리
          </button>
        </div>
        <div role="group" aria-label="분류별 보기" className="dym-portfolio-filters">
          {filters.map(({ id, name, count, nested }) => (
            <button
              type="button"
              key={id}
              data-nested={nested || undefined}
              className="hk-btn hk-btn--ghost"
              aria-pressed={!review && !current && category === id}
              onClick={() => choose(id)}
            >
              <span>{name}</span>
              <span>
                {count}
                <span className="hk-visually-hidden">건</span>
              </span>
            </button>
          ))}
        </div>
        <div className="hk-select dym-portfolio-select">
          <select aria-label="분류" value={category} onChange={(e) => choose(e.target.value)}>
            {filters.map(({ id, name, count }) => (
              <option key={id} value={id}>
                {name} ({count})
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="dym-portfolio-list">
        <div className="dym-portfolio-tools" ref={top} tabIndex={-1}>
          <div className="dym-portfolio-tools__title">
            <h2>저장한 기록</h2>
            <span className="hk-text-ui hk-text-muted" aria-live="polite">
              {rows.length > 0 && `기록 ${rows.length}건`}
            </span>
          </div>
          <div className="dym-portfolio-search">
            <Icon name="search" small />
            <input
              id="career-search"
              className="hk-input"
              aria-label="기록 검색"
              placeholder="이름, 내용, 코멘트 검색"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <button
            className="hk-btn hk-btn--primary"
            type="button"
            disabled={busy}
            onClick={() => onAdd(selected?.id ?? (category === ':specs' ? 'skills' : undefined))}
          >
            <Icon name="plus" small /> 직접 추가
          </button>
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
          {(due > 0 || review === 'due') && (
            <button
              className="hk-btn hk-btn--ghost hk-btn--sm dym-career-renew"
              type="button"
              aria-pressed={review === 'due'}
              onClick={() => toggleCheck('due')}
            >
              <Icon name="alert" small /> 갱신 확인 {due}건
            </button>
          )}
          {(unlinked.size > 0 || review === 'unlinked') && (
            <button className="hk-btn hk-btn--ghost hk-btn--sm" type="button" aria-pressed={review === 'unlinked'} onClick={() => toggleCheck('unlinked')}>
              미연결 프로젝트 {unlinked.size}건
            </button>
          )}
          {(search || category || review) && (
            <button type="button" className="hk-btn hk-btn--sm hk-btn--ghost" onClick={reset}>
              <Icon name="x" small /> 조건 지우기
            </button>
          )}
        </div>
        {review === 'due' && <p className="hk-help">기록된 만료일이 지났거나 90일 이내인 자격입니다. 갱신했다면 만료일을 수정하세요.</p>}
        {review === 'unlinked' && <p className="hk-help">프로젝트 이름을 누르고 ‘연결 추가’에서 근무한 회사와 사용한 기술을 연결하세요.</p>}
        {!rows.length && (
          <p className="dym-portfolio-empty">
            {!graph.items.length
              ? '아직 기록이 없습니다. 회사, 프로젝트, 기술 등 첫 기록을 추가하세요.'
              : selected && !counts.has(selected.id) && !search && !current
                ? `‘${selected.name}’에 저장한 기록이 없습니다. 직접 추가를 누르면 이 분류로 시작합니다.`
                : '검색 조건에 맞는 기록이 없습니다.'}
          </p>
        )}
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
                {!timeline && (i === 0 || item.categoryId !== rows[i - 1]?.item.categoryId) && (
                  <div className="dym-portfolio-group">
                    <h3>{item.categoryName}</h3>
                    <button
                      type="button"
                      className="hk-btn hk-btn--ghost hk-btn--sm"
                      aria-label={item.categoryName + ' 추가'}
                      disabled={busy}
                      onClick={() => onAdd(item.categoryId)}
                    >
                      <Icon name="plus" small /> 추가
                    </button>
                  </div>
                )}
                <div className="dym-career-row">
                  <div className="dym-career-meta">
                    {timeline && <span className="hk-badge">{item.categoryName}</span>}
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
                    <Detail item={item} period={label} expanded={words.length > 0} />
                    {first && linked && (
                      <button
                        type="button"
                        className="hk-btn hk-btn--sm hk-btn--ghost dym-career-link"
                        onClick={() => navigate(focus.includes(item.id) ? focus.slice(0, focus.indexOf(item.id) + 1) : [...focus, item.id])}
                      >
                        <span className="hk-visually-hidden">
                          {item.name} 연결 기록 {linked.size}건
                        </span>
                        <span>
                          {single ||
                            [...linked.keys()]
                              .slice(0, 3)
                              .map((id) => byId.get(id)?.name)
                              .join(' · ')}
                          {!single && linked.size > 3 && ` 외 ${linked.size - 3}건`}
                        </span>
                        <Icon name="chevron-right" small />
                      </button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
