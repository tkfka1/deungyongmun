import { useEffect, useState } from 'react';
import { CAREER_KINDS, type CareerDraft, type CareerGraph } from '../../shared/career.js';
import { ErrorBanner } from '../ui/parts';
import { go, href } from '../ui/route';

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

export function CareerNotes() {
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<CareerDraft | null>(null);
  const [graph, setGraph] = useState<CareerGraph | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState<'organize' | 'save' | 'resume' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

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
          <h1>경력 기록</h1>
          <p className="hk-page-header__desc">회사, 프로젝트, 기술, 자격증처럼 기억나는 내용을 자유롭게 적으세요.</p>
        </div>
        <div className="hk-page-header__actions">
          <a className="hk-btn" href={href('profile')}>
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
          {draft.items.map((item, index) => (
            <fieldset key={index} disabled={busy !== null}>
              <legend>{CAREER_KINDS[item.kind]}</legend>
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
        <h2 id="career-saved">저장한 기록</h2>
        {graph && !graph.items.length && <p>저장한 경력 기록이 없습니다.</p>}
        {graph && graph.items.length > 0 && (
          <>
            <p>이력서에 넣을 항목을 선택하세요.</p>
            <ul className="dym-career-items">
              {graph.items.map((item) => (
                <li key={item.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={selected.includes(item.id)}
                      disabled={busy !== null || (selected.length >= 100 && !selected.includes(item.id))}
                      onChange={(e) => setSelected(e.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))}
                    />{' '}
                    {item.name} · {CAREER_KINDS[item.kind]}
                  </label>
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
              disabled={busy !== null || !selected.length}
              onClick={() =>
                void run('resume', async () => {
                  const resume = await request<{ id: string }>('/resume', { ids: selected });
                  go('profile', resume.id);
                })
              }
            >
              선택한 기록으로 이력서 만들기
            </button>
          </>
        )}
      </section>
    </main>
  );
}
