import { request } from '../api';
import { agentMode } from '../agentMode';
import { AgentRequest } from '../AgentRequest';
import { careerMemoTask } from '../muse';
import { useEffect, useState } from 'react';
import { DEFAULT_CAREER_CATEGORIES, type CareerDraft, type CareerGraph, type CareerItemPayload } from '../../shared/career.js';
import { employmentMonths } from '../../shared/careerDates.js';
import { CareerItemDialog } from './CareerItemDialog';
import { CareerIntakePanel } from './CareerIntakePanel';
import { CareerRecords } from './CareerRecords';
import { Icon } from '../ui/Icon';
import { FormDialog } from '../ui/FormDialog';
import { ErrorBanner } from '../ui/parts';
import { go, href } from '../ui/route';
import { CareerProfile } from './CareerProfile';
import './portfolio.css';

function career<T>(profileId: string, path = '', body?: unknown) {
  return request<T>(`/api/career${path}`, {
    headers: { 'X-Dym-Profile': profileId },
    ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
  });
}

type Edit = { type: 'category'; id: string; name: string } | { type: 'item'; id?: string; categoryId?: string };

export function CareerNotes({ profileId, museStart, onMuseSetup }: { profileId: string; museStart: boolean; onMuseSetup: () => void }) {
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<CareerDraft | null>(null);
  const [graph, setGraph] = useState<CareerGraph | null>(null);
  const [busy, setBusy] = useState<'organize' | 'save' | 'resume' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [editing, setEditing] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const categories = graph?.categories ?? DEFAULT_CAREER_CATEGORIES;
  const now = new Date();
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const months = employmentMonths(graph?.items ?? [], today);
  const duration = [months >= 12 && `${Math.floor(months / 12)}년`, months % 12 && `${months % 12}개월`].filter(Boolean).join(' ');

  async function saveItem(payload: CareerItemPayload) {
    if (edit?.type !== 'item') return;
    const path = edit.id ? `/items/${encodeURIComponent(edit.id)}` : '/items';
    const updated = await career<CareerGraph>(profileId, path, payload);
    setGraph(updated);
    setEdit(null);
    setNotice(edit.id ? '경력 기록을 수정했습니다.' : '경력 기록을 추가했습니다.');
  }

  function openEdit(value: Edit) {
    setEditError(null);
    setEdit(value);
  }

  async function saveEdit() {
    if (edit?.type !== 'category' || editing) return;
    setEditing(true);
    setEditError(null);
    try {
      const updated = await career<CareerGraph>(profileId, '/categories', { id: edit.id || undefined, name: edit.name });
      setGraph(updated);
      setEdit(null);
      setNotice('분류를 저장했습니다.');
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setEditing(false);
    }
  }

  useEffect(() => {
    void career<CareerGraph>(profileId)
      .then(setGraph)
      .catch((err: Error) => setError(err.message));
  }, [profileId]);

  const [showInterview, setShowInterview] = useState(museStart);
  const awaitingFirstRecord = museStart && graph?.items.length === 0;
  useEffect(() => {
    if (!showInterview || edit || busy) return;
    let active = true;
    const refresh = () => {
      void career<CareerGraph>(profileId).then(
        (latest) => {
          if (active) setGraph(latest);
        },
        (err: Error) => {
          if (active) setError(err.message);
        },
      );
    };
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, [showInterview, profileId, edit, busy]);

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
    <main id="main" className="dym-page dym-career dym-portfolio">
      <header className="dym-portfolio-head">
        <div>
          <h1>포트폴리오</h1>
          <CareerProfile profileId={profileId} duration={duration} />
        </div>
        <div className="hk-cluster">
          {agentMode && !museStart && (
            <button type="button" className="hk-btn hk-btn--ghost hk-btn--sm" aria-expanded={showInterview} onClick={() => setShowInterview(!showInterview)}>
              <Icon name="message" small /> 희망 조건과 경력
            </button>
          )}
          <a className="hk-btn hk-btn--ghost hk-btn--sm" href={href('resume', 'list')}>
            <Icon name="file" small /> 이력서 목록
          </a>
          {graph && graph.items.length > 0 && (
            <button
              className="hk-btn hk-btn--sm"
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void run('resume', async () => {
                  const resume = await career<{ id: string }>(profileId, '/resume', {});
                  go('resume', `edit/${resume.id}`);
                })
              }
            >
              {busy === 'resume' ? '초안 만드는 중…' : '이력서 초안 만들기'}
            </button>
          )}
        </div>
      </header>
      {error && <ErrorBanner message={error} onClose={() => setError(null)} />}
      <p role="status" className="dym-career-notice">
        {notice}
      </p>
      {showInterview ? (
        graph && (
          <CareerIntakePanel
            profileId={profileId}
            graph={graph}
            onMuseSetup={onMuseSetup}
            onRecord={(categoryId, id) => openEdit({ type: 'item', categoryId, id })}
            onRefresh={() =>
              run('save', async () => {
                setGraph(await career<CareerGraph>(profileId));
                setNotice('최신 기록을 불러왔습니다.');
              })
            }
          />
        )
      ) : agentMode ? (
        <div className="hk-cluster">
          <AgentRequest label="Muse로 경력 메모 정리" task={careerMemoTask} />
          <button
            className="hk-btn hk-btn--sm hk-btn--ghost"
            type="button"
            disabled={busy !== null}
            onClick={() =>
              void run('save', async () => {
                setGraph(await career<CareerGraph>(profileId));
                setNotice('최신 기록을 불러왔습니다.');
              })
            }
          >
            <Icon name="refresh" small /> 기록 다시 읽기
          </button>
        </div>
      ) : (
        <form
          className="hk-panel dym-career-panel dym-career-capture"
          onSubmit={(e) => {
            e.preventDefault();
            void run('organize', async () => setDraft(await career<CareerDraft>(profileId, '/organize', { text })));
          }}
        >
          <label className="hk-label" htmlFor="career-memo">
            경력 메모
          </label>
          <textarea
            id="career-memo"
            className="hk-textarea"
            rows={2}
            placeholder="회사, 프로젝트, 기술을 자유롭게 적어 주세요."
            maxLength={8000}
            value={text}
            disabled={busy !== null}
            aria-describedby="career-memo-help"
            onChange={(e) => {
              setText(e.target.value);
              setDraft(null);
            }}
          />
          <button className="hk-btn" disabled={!graph || busy !== null || !text.trim()} type="submit">
            {busy === 'organize' ? '정리 중…' : 'AI로 정리'}
          </button>
          <p className="hk-help" id="career-memo-help">
            {text.trim()
              ? '메모와 분류, 일치하는 기록 이름을 기본 AI에 보냅니다. 정리 결과는 확인 후 저장합니다.'
              : 'AI가 메모를 분류하고 관련 기록을 연결합니다.'}
          </p>
        </form>
      )}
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
                setGraph(await career<CareerGraph>(profileId, '/memos', { text, draft }));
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
      {!graph && !error && <p className="hk-text-muted">기록을 불러오고 있습니다.</p>}
      {awaitingFirstRecord ? (
        <section className="dym-first-record" aria-label="저장한 기록">
          <div className="dym-portfolio-group">
            <h2>첫 기록 추가</h2>
            <button
              className="hk-btn hk-btn--sm hk-btn--ghost"
              type="button"
              disabled={busy !== null}
              onClick={() => openEdit({ type: 'category', id: '', name: '' })}
            >
              <Icon name="settings" small /> 분류 관리
            </button>
          </div>
          <div className="hk-cluster">
            {categories.map((category) => (
              <button
                type="button"
                key={category.id}
                className="hk-btn"
                disabled={busy !== null}
                onClick={() => openEdit({ type: 'item', categoryId: category.id })}
              >
                <Icon name="plus" small /> {category.name}
              </button>
            ))}
          </div>
        </section>
      ) : (
        graph && (
          <CareerRecords
            graph={graph}
            today={today}
            busy={busy !== null}
            onAdd={(categoryId) => openEdit({ type: 'item', categoryId })}
            onManage={() => openEdit({ type: 'category', id: '', name: '' })}
            onEdit={(item) => openEdit({ type: 'item', id: item.id })}
          />
        )
      )}
      {edit?.type === 'item' && graph && (
        <CareerItemDialog
          graph={graph}
          initialCategory={edit.categoryId}
          item={graph.items.find((item) => item.id === edit.id)}
          onClose={() => setEdit(null)}
          onSave={saveItem}
        />
      )}
      {edit?.type === 'category' && (
        <FormDialog open title="분류 관리" submitLabel="저장" error={editError} busy={editing} onClose={() => setEdit(null)} onSubmit={() => void saveEdit()}>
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
        </FormDialog>
      )}
    </main>
  );
}
