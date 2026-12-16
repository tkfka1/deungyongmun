import { useEffect, useState } from 'react';
import { DEFAULT_CAREER_CATEGORIES, type CareerDraft, type CareerGraph } from '../../shared/career.js';
import { FormDialog } from '../ui/FormDialog';
import { ErrorBanner } from '../ui/parts';
import { go, href } from '../ui/route';
import { CareerProfile } from './CareerProfile';

async function request<T>(path = '', body?: unknown): Promise<T> {
  const response = await fetch(
    `/api/career${path}`,
    body === undefined
      ? undefined
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  if (response.status === 401) window.location.href = '/login';
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? '요청을 처리하지 못했습니다.');
  return data as T;
}

type Edit = { type: 'category'; id: string; name: string } | { type: 'item'; id: string; name: string; categoryId: string; comment: string };

export function CareerNotes() {
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<CareerDraft | null>(null);
  const [graph, setGraph] = useState<CareerGraph | null>(null);
  const [busy, setBusy] = useState<'organize' | 'save' | 'resume' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [editing, setEditing] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const categories = graph?.categories ?? DEFAULT_CAREER_CATEGORIES;
  const editedItem = edit?.type === 'item' ? graph?.items.find((item) => item.id === edit.id) : null;
  const searchWords = search.trim().normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
  const items = graph?.items ?? [];
  const visibleItems = items.filter((item) => {
    if (categoryFilter && item.categoryId !== categoryFilter) return false;
    if (!searchWords.length) return true;
    const searchable = [item.name, item.categoryName, item.detail, item.comment].join(' ').normalize('NFKC').toLowerCase();
    return searchWords.every((word) => searchable.includes(word));
  });

  function openEdit(value: Edit) {
    setEditError(null);
    setEdit(value);
  }

  async function saveEdit() {
    if (!edit || editing) return;
    setEditing(true);
    setEditError(null);
    try {
      const updated =
        edit.type === 'category'
          ? await request<CareerGraph>('/categories', { id: edit.id || undefined, name: edit.name })
          : await request<CareerGraph>(`/items/${encodeURIComponent(edit.id)}`, { name: edit.name, categoryId: edit.categoryId, comment: edit.comment });
      setGraph(updated);
      setEdit(null);
      setNotice(edit.type === 'category' ? '분류를 저장했습니다.' : '경력 기록을 수정했습니다.');
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setEditing(false);
    }
  }

  useEffect(() => {
    void request<CareerGraph>()
      .then(setGraph)
      .catch((err: Error) => setError(err.message));
  }, []);

  async function run(action: NonNullable<typeof busy>, work: () => Promise<void>) {
    setBusy(action);
    setError(null);
    setNotice('');
    try {
      await work();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <main id="main" className="dym-page dym-page--narrow dym-career">
      <div className="hk-page-header">
        <div className="hk-page-header__text">
          <h1>내 경력</h1>
          <p className="hk-page-header__desc">회사, 프로젝트, 기술, 자격증처럼 기억나는 내용을 자유롭게 적으세요.</p>
        </div>
        <div className="hk-page-header__actions">
          <CareerProfile />
          <a className="hk-btn" href={href('resume', 'list')}>
            이력서 목록
          </a>
        </div>
      </div>
      {error && <ErrorBanner message={error} onClose={() => setError(null)} />}
      <p role="status">{notice}</p>
      <form
        className="hk-panel dym-career-panel"
        onSubmit={(e) => {
          e.preventDefault();
          void run('organize', async () => setDraft(await request<CareerDraft>('/organize', { text })));
        }}
      >
        <label className="hk-label" htmlFor="career-memo">
          경력 메모
        </label>
        <textarea
          id="career-memo"
          className="hk-textarea"
          rows={5}
          maxLength={8000}
          value={text}
          disabled={busy !== null}
          onChange={(e) => {
            setText(e.target.value);
            setDraft(null);
          }}
        />
        <button className="hk-btn hk-btn--primary" disabled={busy !== null || !text.trim()} type="submit">
          {busy === 'organize' ? '정리 중…' : 'AI로 정리'}
        </button>
      </form>
      {draft && (
        <section className="hk-panel dym-career-panel" aria-labelledby="career-review">
          <h2 id="career-review">정리 결과 확인</h2>
          <p className="hk-text-ui hk-text-muted">AI가 입력한 메모를 기준으로 분류를 제안합니다. 저장하기 전에 분류를 바꿀 수 있습니다.</p>
          {draft.items.map((item, index) => (
            <fieldset key={index} disabled={busy !== null}>
              <legend>{item.name || '경력 항목'}</legend>
              <label className="hk-label" htmlFor={`career-kind-${index}`}>
                분류
              </label>
              <div className="hk-select">
                <select
                  id={`career-kind-${index}`}
                  value={item.kind}
                  onChange={(e) => {
                    const kind = e.target.value;
                    setDraft({ ...draft, items: draft.items.map((entry, n) => (n === index ? { ...entry, kind } : entry)) });
                  }}
                >
                  {categories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </div>
              <button
                className="hk-btn hk-btn--ghost hk-btn--sm"
                type="button"
                disabled={draft.items.length === 1}
                aria-label={`${item.name} 항목 제거`}
                onClick={() =>
                  setDraft({
                    items: draft.items.filter((_, n) => n !== index),
                    links: draft.links
                      .filter((link) => link.from !== index && link.to !== index)
                      .map((link) => ({ ...link, from: link.from > index ? link.from - 1 : link.from, to: link.to > index ? link.to - 1 : link.to })),
                  })
                }
              >
                항목 제거
              </button>
              <label className="hk-label" htmlFor={`career-name-${index}`}>
                항목 이름
              </label>
              <input
                id={`career-name-${index}`}
                className="hk-input"
                maxLength={120}
                value={item.name}
                onChange={(e) => {
                  const name = e.target.value;
                  setDraft({ ...draft, items: draft.items.map((i, n) => (n === index ? { ...i, name } : i)) });
                }}
              />
              <label className="hk-label" htmlFor={`career-detail-${index}`}>
                세부 내용
              </label>
              <textarea
                id={`career-detail-${index}`}
                className="hk-textarea"
                rows={2}
                maxLength={1000}
                value={item.detail}
                onChange={(e) => {
                  const detail = e.target.value;
                  setDraft({ ...draft, items: draft.items.map((i, n) => (n === index ? { ...i, detail } : i)) });
                }}
              />
            </fieldset>
          ))}
          {draft.links.length > 0 && (
            <>
              <h3>관계</h3>
              <ul>
                {draft.links.map((link, index) => (
                  <li key={index}>
                    {draft.items[link.from]?.name} → {link.label} → {draft.items[link.to]?.name}{' '}
                    <button
                      className="hk-btn hk-btn--ghost hk-btn--sm"
                      type="button"
                      disabled={busy !== null}
                      aria-label={`${draft.items[link.from]?.name}에서 ${draft.items[link.to]?.name}으로 연결 제거`}
                      onClick={() => setDraft({ ...draft, links: draft.links.filter((_, n) => n !== index) })}
                    >
                      제거
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <button
            className="hk-btn hk-btn--primary"
            type="button"
            disabled={busy !== null || draft.items.some((i) => !i.name.trim())}
            onClick={() =>
              void run('save', async () => {
                setGraph(await request<CareerGraph>('/memos', { text, draft }));
                setDraft(null);
                setText('');
                setNotice('경력 기록에 저장했습니다.');
              })
            }
          >
            경력 기록에 저장
          </button>
        </section>
      )}
      <section className="hk-panel dym-career-panel" aria-labelledby="career-saved">
        <div className="hk-cluster dym-career-saved__header">
          <h2 id="career-saved">저장한 기록</h2>
          <button className="hk-btn" type="button" disabled={!graph || busy !== null} onClick={() => openEdit({ type: 'category', id: '', name: '' })}>
            분류 관리
          </button>
        </div>
        {graph && !graph.items.length && <p>저장한 경력 기록이 없습니다.</p>}
        {graph && graph.items.length > 0 && (
          <>
            <p className="hk-text-ui hk-text-muted">이력서 초안을 만들 때 저장한 경력 기록을 자동으로 가져옵니다.</p>
            <div className="dym-two">
              <div className="hk-field">
                <label className="hk-label" htmlFor="career-search">
                  기록 검색
                </label>
                <input id="career-search" className="hk-input" type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
              </div>
              <div className="hk-field">
                <label className="hk-label" htmlFor="career-category-filter">
                  분류
                </label>
                <div className="hk-select">
                  <select id="career-category-filter" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>
                    <option value="">모든 분류</option>
                    {categories.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
            <p className="hk-text-ui hk-text-muted" aria-live="polite">
              {visibleItems.length ? `기록 ${visibleItems.length}건` : '검색 조건에 맞는 기록이 없습니다.'}
            </p>
            <ul className="dym-career-items">
              {visibleItems.map((item) => (
                <li key={item.id}>
                  <div className="hk-cluster">
                    <button
                      className="hk-btn hk-btn--ghost hk-btn--sm"
                      type="button"
                      onClick={() => openEdit({ type: 'item', id: item.id, name: item.name, categoryId: item.categoryId, comment: item.comment })}
                    >
                      {item.name}
                    </button>
                    <span className="hk-badge">{item.categoryName}</span>
                  </div>
                  {item.comment && <p className="hk-text-ui hk-text-muted">코멘트 · {item.comment}</p>}
                  {item.detail && <p>{item.detail}</p>}
                  {graph.links
                    .filter((l) => l.from === item.id)
                    .map((l) => (
                      <p key={l.to + l.label}>
                        {l.label} · {graph.items.find((i) => i.id === l.to)?.name}
                      </p>
                    ))}
                </li>
              ))}
            </ul>
            <button
              className="hk-btn hk-btn--primary"
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void run('resume', async () => {
                  const resume = await request<{ id: string }>('/resume', {});
                  go('resume', `edit/${resume.id}`);
                })
              }
            >
              {busy === 'resume' ? '초안 만드는 중…' : '이력서 초안 만들기'}
            </button>
          </>
        )}
      </section>
      {edit && (
        <FormDialog
          open
          title={edit.type === 'category' ? '분류 관리' : '경력 기록 수정'}
          submitLabel="저장"
          error={editError}
          busy={editing}
          onClose={() => setEdit(null)}
          onSubmit={() => void saveEdit()}
        >
          {edit.type === 'category' ? (
            <>
              <div className="hk-field">
                <label className="hk-label" htmlFor="career-category-choice">
                  편집할 분류
                </label>
                <div className="hk-select">
                  <select
                    id="career-category-choice"
                    value={edit.id}
                    onChange={(e) => {
                      const id = e.target.value;
                      setEdit({ type: 'category', id, name: categories.find((category) => category.id === id)?.name ?? '' });
                    }}
                  >
                    <option value="">새 분류 추가</option>
                    {categories.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="hk-field">
                <label className="hk-label" htmlFor="career-category-name">
                  분류 이름
                </label>
                <input
                  id="career-category-name"
                  className="hk-input"
                  required
                  maxLength={60}
                  value={edit.name}
                  onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                />
              </div>
            </>
          ) : (
            <>
              {editedItem?.detail && <p className="hk-text-ui hk-text-muted">{editedItem.detail}</p>}
              <div className="hk-field">
                <label className="hk-label" htmlFor="career-edit-name">
                  항목 이름
                </label>
                <input
                  id="career-edit-name"
                  className="hk-input"
                  required
                  maxLength={120}
                  value={edit.name}
                  onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                />
              </div>
              <div className="hk-field">
                <label className="hk-label" htmlFor="career-edit-kind">
                  분류
                </label>
                <div className="hk-select">
                  <select id="career-edit-kind" value={edit.categoryId} onChange={(e) => setEdit({ ...edit, categoryId: e.target.value })}>
                    {categories.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="hk-field">
                <label className="hk-label" htmlFor="career-edit-comment">
                  코멘트
                </label>
                <textarea
                  id="career-edit-comment"
                  className="hk-textarea"
                  rows={4}
                  maxLength={4000}
                  value={edit.comment}
                  onChange={(e) => setEdit({ ...edit, comment: e.target.value })}
                />
                <p className="hk-help">이 코멘트는 경력 기록에만 표시됩니다.</p>
              </div>
            </>
          )}
        </FormDialog>
      )}
    </main>
  );
}
