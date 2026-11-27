import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { renderResumeHtml } from '../shared/render.js';
import { collectItems, type Annotation, type ResumeRecord } from '../shared/resume.js';
import { api, type ResumeSummary } from './api';

export interface Checked {
  itemId: string;
  text: string;
  comment: string;
}

/** 미리보기에서만 쓰는 스타일. PDF에는 들어가지 않는다. */
const PREVIEW_STYLE = `
[data-item] { cursor: pointer; border-radius: 4px; position: relative; }
[data-item]:hover { background: #f3f4f6; }
[data-item].dym-checked { background: #fef3c7; }
[data-item].dym-checked[data-note]::after { content: '✎ ' attr(data-note); display: block; font-size: 8.5pt; color: #92400e; }
[data-item].dym-active { outline: 2px solid #f59e0b; }
`;

interface Props {
  onCheckedChange: (checked: Checked[]) => void;
  /** 맞춤 대상 공고 id. null이면 공고 없이 다듬기 */
  jobId: string | null;
  onJobChange: (jobId: string | null) => void;
}

export function ResumeView({ onCheckedChange, jobId: _jobId, onJobChange: _onJobChange }: Props) {
  const [list, setList] = useState<ResumeSummary[]>([]);
  const [record, setRecord] = useState<ResumeRecord | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    api
      .resumes()
      .then((rs) => {
        setList(rs);
        if (rs[0]) return api.resume(rs[0].id).then(setRecord);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!record) return;
    api.annotations(record.id).then(setAnnotations).catch((e: Error) => setError(e.message));
  }, [record]);

  const items = useMemo(() => (record ? collectItems(record.data) : new Map()), [record]);
  const html = useMemo(() => (record ? renderResumeHtml(record.data, { fontBase: '/fonts/' }) : ''), [record]);

  useEffect(() => {
    onCheckedChange(
      annotations
        .filter((a) => items.has(a.itemId))
        .map((a) => ({ itemId: a.itemId, text: items.get(a.itemId)!.text, comment: a.comment })),
    );
  }, [annotations, items, onCheckedChange]);

  const toggle = useCallback(
    async (itemId: string) => {
      if (!record) return;
      const exists = annotations.some((a) => a.itemId === itemId);
      try {
        if (exists) {
          await api.deleteAnnotation(record.id, itemId);
          setAnnotations((prev) => prev.filter((a) => a.itemId !== itemId));
          setActive((cur) => (cur === itemId ? null : cur));
        } else {
          const a = await api.saveAnnotation(record.id, itemId, '');
          setAnnotations((prev) => [...prev, a]);
          setActive(itemId);
        }
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [record, annotations],
  );

  const saveComment = async (itemId: string, comment: string) => {
    if (!record) return;
    try {
      const a = await api.saveAnnotation(record.id, itemId, comment);
      setAnnotations((prev) => prev.map((x) => (x.itemId === itemId ? a : x)));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // 미리보기 문서에 클릭 처리와 표시를 붙인다.
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;
  const onFrameLoad = () => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    const style = doc.createElement('style');
    style.textContent = PREVIEW_STYLE;
    doc.head.appendChild(style);
    doc.addEventListener('click', (ev) => {
      const el = (ev.target as Element).closest('[data-item]');
      const id = el?.getAttribute('data-item');
      if (id) toggleRef.current(id);
    });
    const fit = () => {
      if (frame.current) frame.current.style.height = `${doc.documentElement.scrollHeight}px`;
    };
    fit();
    doc.fonts?.ready.then(fit);
    paintMarks();
  };

  const paintMarks = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    const byId = new Map(annotations.map((a) => [a.itemId, a]));
    doc.querySelectorAll<HTMLElement>('[data-item]').forEach((el) => {
      const a = byId.get(el.dataset.item!);
      el.classList.toggle('dym-checked', !!a);
      el.classList.toggle('dym-active', el.dataset.item === active);
      if (a?.comment) el.setAttribute('data-note', a.comment);
      else el.removeAttribute('data-note');
    });
  }, [annotations, active]);

  useEffect(paintMarks, [paintMarks]);

  const downloadPdf = async () => {
    if (!record) return;
    setBusy(true);
    setError(null);
    try {
      await api.downloadPdf(record.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const switchResume = (id: string) => {
    setAnnotations([]);
    setActive(null);
    api.resume(id).then(setRecord).catch((e: Error) => setError(e.message));
  };

  return (
    <div className="resume-view">
      <div className="bar">
        {list.length > 1 ? (
          <select value={record?.id ?? ''} onChange={(e) => switchResume(e.target.value)}>
            {list.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </select>
        ) : (
          <span className="title">{record?.title ?? '이력서'}</span>
        )}
        <span className="chip">체크 {annotations.length}곳</span>
        <span className="spacer" />
        <button className="btn primary" onClick={downloadPdf} disabled={!record || busy}>
          {busy ? 'PDF 만드는 중…' : 'PDF 다운로드'}
        </button>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
          <button onClick={() => setError(null)} aria-label="닫기">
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
                  <button className="x" onClick={() => toggle(a.itemId)} aria-label="체크 해제">
                    ×
                  </button>
                </div>
                <textarea
                  key={`${a.itemId}-${a.comment}`}
                  defaultValue={a.comment}
                  placeholder="메모: 어떻게 고치고 싶은지 적어 주세요"
                  onBlur={(e) => e.target.value !== a.comment && saveComment(a.itemId, e.target.value)}
                />
              </div>
            ))}
          </aside>
        )}
      </div>
    </div>
  );
}
