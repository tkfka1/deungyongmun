import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { wordDiff } from '../shared/diff.js';
import { escapeHtml, renderResumeHtml } from '../shared/render.js';
import { api } from './api';
import type { Proposal } from './aiApi';
import type { Workspace } from './workspace';

export type { Checked } from './workspace';

/** 미리보기에서만 쓰는 스타일. PDF에는 들어가지 않는다. */
const PREVIEW_STYLE = `
[data-item] { cursor: pointer; border-radius: 4px; position: relative; }
[data-item]:hover { background: #f3f4f6; }
[data-item].dym-checked { background: #fef3c7; }
[data-item].dym-checked[data-note]::after { content: '✎ ' attr(data-note); display: block; font-size: 8.5pt; color: #92400e; }
[data-item].dym-prop { background: #f0fdf4; outline: 1px solid #86efac; cursor: default; padding: 2px 4px; }
[data-item].dym-prop.dym-risky { background: #fffbeb; outline-color: #fbbf24; }
.dym-prop del { background: #fee2e2; color: #991b1b; }
.dym-prop ins { background: #bbf7d0; text-decoration: none; }
.dym-acts { display: flex; flex-wrap: wrap; gap: 4px 6px; align-items: center; margin-top: 3px; font-size: 8pt; color: #4b5563; }
.dym-acts .dym-tag { color: #0f766e; }
.dym-acts .dym-warn { color: #b45309; }
.dym-acts .dym-sp { flex: 1; }
.dym-acts button { font: inherit; font-size: 8pt; padding: 1px 8px; border-radius: 5px; border: 1px solid #d1d5db; background: #fff; cursor: pointer; }
.dym-acts button.dym-ok { border-color: #0f766e; color: #0f766e; }
`;

function proposalHtml(p: Proposal): string {
  const diff = wordDiff(p.before, p.after)
    .map((d) => (d.kind === 'same' ? escapeHtml(d.text) : d.kind === 'del' ? `<del>${escapeHtml(d.text)}</del>` : `<ins>${escapeHtml(d.text)}</ins>`))
    .join('');
  const warn = p.addsClaims
    ? `<span class="dym-warn">⚠ 확인 필요${p.newTerms.length ? `: ${escapeHtml(p.newTerms.join(', '))}` : ''}${p.newNumbers.length ? ` 숫자 ${escapeHtml(p.newNumbers.join(', '))}` : ''}</span>`
    : '<span>새 사실 없음</span>';
  return `${diff}<div class="dym-acts">${p.requirement ? `<span class="dym-tag">공고: ${escapeHtml(p.requirement)}</span>` : ''}${warn}<span class="dym-sp"></span>
<button class="dym-ok" data-act="accept" data-pid="${escapeHtml(p.id)}">수락</button><button data-act="reject" data-pid="${escapeHtml(p.id)}">거절</button><button data-act="edit" data-pid="${escapeHtml(p.id)}">고쳐서 수락</button></div>
<div class="dym-acts"><span>${escapeHtml(p.reason)}</span></div>`;
}

export function ResumeView({ ws, onClearJob }: { ws: Workspace; onClearJob: () => void }) {
  const { record, list, annotations, pending, items } = ws;
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const html = useMemo(() => (record ? renderResumeHtml(record.data, { fontBase: '/fonts/' }) : ''), [record]);
  const pendingByItem = useMemo(() => new Map(pending.map((p) => [p.itemId, p])), [pending]);

  const handlers = useRef({ ws, pendingByItem, setActive });
  handlers.current = { ws, pendingByItem, setActive };

  const paint = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    const byId = new Map(annotations.map((a) => [a.itemId, a]));
    doc.querySelectorAll<HTMLElement>('[data-item]').forEach((el) => {
      const id = el.dataset.item!;
      const original = items.get(id)?.text ?? el.dataset.orig ?? el.textContent ?? '';
      const p = pendingByItem.get(id);
      if (p) {
        if (el.dataset.pid !== p.id) {
          el.innerHTML = proposalHtml(p);
          el.dataset.pid = p.id;
        }
      } else if (el.dataset.pid) {
        el.textContent = original;
        delete el.dataset.pid;
      }
      el.classList.toggle('dym-prop', !!p);
      el.classList.toggle('dym-risky', !!p?.addsClaims);
      const a = byId.get(id);
      el.classList.toggle('dym-checked', !!a && !p);
      if (a?.comment && !p) el.setAttribute('data-note', a.comment);
      else el.removeAttribute('data-note');
    });
    if (frame.current) frame.current.style.height = `${doc.documentElement.scrollHeight}px`;
  }, [annotations, pendingByItem, items]);

  const onFrameLoad = () => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    const style = doc.createElement('style');
    style.textContent = PREVIEW_STYLE;
    doc.head.appendChild(style);
    doc.addEventListener('click', (ev) => {
      const h = handlers.current;
      const target = ev.target as Element;
      const btn = target.closest<HTMLElement>('button[data-act]');
      if (btn) {
        const pid = btn.dataset.pid!;
        const act = btn.dataset.act;
        if (act === 'accept') h.ws.accept(pid);
        else if (act === 'reject') h.ws.reject(pid);
        else if (act === 'edit') {
          const p = [...h.pendingByItem.values()].find((x) => x.id === pid);
          const text = window.prompt('수락할 문장을 고쳐 주세요', p?.after ?? '');
          if (text !== null && text.trim()) h.ws.accept(pid, text.trim());
        }
        return;
      }
      const el = target.closest<HTMLElement>('[data-item]');
      const id = el?.dataset.item;
      if (!id || h.pendingByItem.has(id)) return;
      h.ws.toggleCheck(id);
      h.setActive(id);
    });
    doc.fonts?.ready.then(() => {
      if (frame.current) frame.current.style.height = `${doc.documentElement.scrollHeight}px`;
    });
    paint();
  };

  useEffect(paint, [paint]);

  const downloadPdf = async () => {
    if (!record) return;
    setBusy(true);
    ws.setError(null);
    try {
      await api.downloadPdf(record.id);
    } catch (e) {
      ws.setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (list && list.length === 0) {
    return (
      <div className="placeholder">
        <h2>이력서가 없습니다</h2>
        <p>"내 경력" 탭에서 새 이력서를 만들거나 기존 이력서를 가져오세요.</p>
      </div>
    );
  }

  const risky = pending.filter((p) => p.addsClaims).length;

  return (
    <div className="resume-view">
      <div className="bar">
        {list && list.length > 1 ? (
          <select value={record?.id ?? ''} onChange={(e) => ws.selectResume(e.target.value)}>
            {list.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </select>
        ) : (
          <span className="title">{record?.title ?? '이력서'}</span>
        )}
        {ws.job ? (
          <span className="chip job" title="이 공고에 맞춰 다듬습니다">
            🎯 {ws.job.company} · {ws.job.title}
            <button className="chip-x" onClick={onClearJob} aria-label="공고 선택 해제">
              ×
            </button>
          </span>
        ) : (
          <span className="chip">공고 없이 다듬기</span>
        )}
        <span className="chip">체크 {annotations.length}곳</span>
        <span className="spacer" />
        <button className="btn primary" onClick={downloadPdf} disabled={!record || busy}>
          {busy ? 'PDF 만드는 중…' : 'PDF 다운로드'}
        </button>
      </div>
      {pending.length > 0 && (
        <div className="pending-bar">
          <b>AI 제안 {pending.length}건 대기 중</b>
          {risky > 0 && <span>· 확인이 필요한 제안 {risky}건</span>}
          <span className="spacer" />
          <button className="btn" onClick={ws.rejectAll}>
            모두 거절
          </button>
          <button className="btn primary" onClick={ws.acceptSafe} disabled={pending.length === risky}>
            확인 불필요한 것 모두 수락
          </button>
        </div>
      )}
      {ws.error && (
        <div className="error" role="alert">
          {ws.error}
          <button onClick={() => ws.setError(null)} aria-label="닫기">
            ×
          </button>
        </div>
      )}
      <div className="canvas-wrap">
        <div className="canvas">
          {record ? (
            <iframe ref={frame} className="page-frame" title="이력서 미리보기" srcDoc={html} onLoad={onFrameLoad} />
          ) : (
            <p className="muted">불러오는 중…</p>
          )}
        </div>
        {annotations.length > 0 && (
          <aside className="notes">
            <h3>체크한 문장</h3>
            <p className="muted small">문장을 다시 누르면 체크가 풀립니다. 메모는 AI에게 함께 전달됩니다.</p>
            {annotations.map((a) => (
              <div key={a.itemId} className={`note${active === a.itemId ? ' active' : ''}`} onClick={() => setActive(a.itemId)}>
                <div className="note-text">
                  {items.get(a.itemId)?.text ?? '(삭제된 문장)'}
                  <button className="x" onClick={() => ws.toggleCheck(a.itemId)} aria-label="체크 해제">
                    ×
                  </button>
                </div>
                <textarea
                  key={`${a.itemId}-${a.comment}`}
                  defaultValue={a.comment}
                  placeholder="메모: 어떻게 고치고 싶은지 적어 주세요"
                  onBlur={(e) => e.target.value !== a.comment && ws.saveComment(a.itemId, e.target.value)}
                />
              </div>
            ))}
          </aside>
        )}
      </div>
    </div>
  );
}
