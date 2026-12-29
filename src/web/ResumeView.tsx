import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import tokensCss from 'hkaiservice/tokens.css?raw';
import { headingId } from '../shared/chatTargets.js';
import { wordDiff } from '../shared/diff.js';
import { escapeHtml, renderResumeHtml } from '../shared/render.js';
import { TEMPLATES, type TemplateId } from '../shared/resume.js';
import { api, type ResumeSummary } from './api';
import type { Proposal } from './aiApi';
import { profileApi } from './profile/profileApi';
import { PaperThumb } from './ui/browse';
import { useDialogs } from './ui/dialogs';
import { toast } from './ui/hk';
import { Icon } from './ui/Icon';
import { Banner, ErrorBanner, ResumePaper } from './ui/parts';
import { href } from './ui/route';
import type { Workspace } from './workspace';

export type { Checked } from './workspace';

/**
 * 미리보기에서만 쓰는 스타일. PDF에는 들어가지 않는다.
 * 이력서 종이는 늘 밝은 화면이므로 hkaiservice 밝은 테마 토큰을 iframe 안에 넣어 쓴다.
 */
const PREVIEW_STYLE = `
[data-item] { cursor: pointer; border-radius: 4px; position: relative; transition: background-color var(--hk-duration-fast) var(--hk-ease-standard); }
[data-item]:hover { background: var(--hk-color-bg-muted); }
[data-item].dym-checked { background: var(--hk-color-warning-subtle); }
[data-item].dym-checked[data-note]::after { content: '메모: ' attr(data-note); display: block; font-size: 8.5pt; color: var(--hk-color-warning-fg); }
[data-item].dym-prop { background: var(--hk-color-success-subtle); cursor: default; padding: 4px 6px; border-radius: 6px; }
[data-item].dym-prop.dym-risky { background: var(--hk-color-warning-subtle); }
.dym-prop del { background: var(--hk-color-danger-subtle); color: var(--hk-color-danger-fg); }
.dym-prop ins { background: var(--hk-color-success-subtle); color: var(--hk-color-success-fg); text-decoration: underline; text-underline-offset: 2px; }
.dym-acts { display: flex; flex-wrap: wrap; gap: 4px 6px; align-items: center; margin-top: 4px; font-size: 8pt; color: var(--hk-color-fg-muted); }
.dym-acts .dym-tag { color: var(--hk-color-accent-fg); }
.dym-acts .dym-warn { color: var(--hk-color-warning-fg); font-weight: 600; }
.dym-acts .dym-sp { flex: 1; }
.dym-acts button { font: inherit; font-size: 8.5pt; font-weight: 600; padding: 3px 10px; border-radius: 6px; border: 0; background: var(--hk-color-bg-control); color: var(--hk-color-fg-default); cursor: pointer; }
.dym-acts button:hover { background: var(--hk-color-bg-emphasis); }
.dym-acts button.dym-ok { background: var(--hk-color-accent-bg); color: var(--hk-color-fg-on-accent); }
.dym-acts button.dym-ok:hover { background: var(--hk-color-accent-bg-hover); }
.dym-acts button:focus-visible { outline: 2px solid var(--hk-color-border-focus); outline-offset: 1px; }
`;

function proposalHtml(p: Proposal, items: Workspace['items'], heading = false): string {
  const diff = wordDiff(p.before, p.after)
    .map((d) => (d.kind === 'same' ? escapeHtml(d.text) : d.kind === 'del' ? `<del>${escapeHtml(d.text)}</del>` : `<ins>${escapeHtml(d.text)}</ins>`))
    .join('');
  const missing = [
    p.newNumbers.length ? `수치·단위·날짜 ${p.newNumbers.join(', ')}` : '',
    p.newTerms.length ? `기술·역할·성과 ${p.newTerms.join(', ')}` : '',
  ].filter(Boolean);
  const warn = heading
    ? '<span class="dym-warn">제목 확인 필요 · 고유명사와 업무 범위를 확인하세요.</span>'
    : p.addsClaims
      ? `<span class="dym-warn">확인 필요 · ${escapeHtml(missing.join(' · ') || '이 항목의 근거와 업무 범위를 확인하세요.')}</span>`
      : '<span>자동 검사 통과</span>';
  const evidence = p.evidence
    .filter((id) => id !== p.itemId)
    .map((id) => items.get(id)?.text)
    .filter((text): text is string => !!text)
    .map((text) => `<div>${escapeHtml(text)}</div>`)
    .join('');
  return `${diff}<div class="dym-acts">${p.requirement ? `<span class="dym-tag">공고: ${escapeHtml(p.requirement)}</span>` : ''}${warn}<span class="dym-sp"></span>
<button type="button" class="dym-ok" data-act="accept" data-pid="${escapeHtml(p.id)}">수락</button><button type="button" data-act="reject" data-pid="${escapeHtml(p.id)}">거절</button><button type="button" data-act="edit" data-pid="${escapeHtml(p.id)}">고쳐서 수락</button></div>
<div class="dym-acts"><span>${escapeHtml(p.reason)}</span>${evidence ? `<details><summary>같은 항목에서 인용한 문장</summary>${evidence}</details>` : ''}</div>`;
}

function NoteRow({
  itemId,
  text,
  comment,
  onSave,
  onRemove,
}: {
  itemId: string;
  text: string;
  comment: string;
  onSave: (c: string) => void;
  onRemove: () => void;
}) {
  const [value, setValue] = useState(comment);
  useEffect(() => setValue(comment), [comment]);
  const fieldId = `note-${itemId}`;
  return (
    <li className="dym-note">
      <div className="hk-field dym-note__field">
        <label className="hk-label dym-note__text" htmlFor={fieldId}>
          {text}
        </label>
        <input
          className="hk-input"
          id={fieldId}
          value={value}
          maxLength={2000}
          placeholder="메모"
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => value !== comment && onSave(value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
          }}
        />
      </div>
      <button className="hk-btn hk-btn--icon" type="button" aria-label={`「${text.slice(0, 20)}」 체크 해제`} data-hk-tooltip="체크 해제" onClick={onRemove}>
        <Icon name="x" />
      </button>
    </li>
  );
}

export function ResumeView({ ws, onClearJob }: { ws: Workspace; onClearJob: () => void }) {
  const { record, list, annotations, pending, items } = ws;
  const dialogs = useDialogs();
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [choosingDocument, setChoosingDocument] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState<TemplateId | null>(null);
  const current: TemplateId = record?.data.template ?? 'classic';

  const chooseTemplate = async (t: TemplateId) => {
    if (!record || savingTemplate) return;
    if (t === current) return setPicking(false);
    setSavingTemplate(t);
    try {
      await profileApi.save(record.id, record.title, { ...record.data, template: t });
      await ws.selectResume(record.id);
      setPicking(false);
      toast(`${TEMPLATES.find((x) => x.id === t)?.name} 레이아웃으로 바꿨습니다.`);
    } catch (e) {
      ws.setError((e as Error).message);
    } finally {
      setSavingTemplate(null);
    }
  };
  const docRef = useRef<Document | null>(null);
  const html = useMemo(() => (record ? renderResumeHtml(record.data, { fontBase: '/fonts/' }) : ''), [record]);
  const pendingByItem = useMemo(() => new Map(pending.map((p) => [p.itemId, p])), [pending]);

  const handlers = useRef({ ws, pendingByItem, dialogs });
  handlers.current = { ws, pendingByItem, dialogs };

  const paint = useCallback(() => {
    const doc = docRef.current;
    if (!doc) return;
    const byId = new Map(annotations.map((a) => [a.itemId, a]));
    // 제목은 체크할 수 있는 본문과 구분하고 제안이 있을 때만 비교·수락 도구를 표시한다.
    doc.querySelectorAll<HTMLElement>('[data-item], .entry-title').forEach((el) => {
      const heading = el.classList.contains('entry-title');
      const id = heading
        ? headingId(el.closest<HTMLElement>('[data-section]')!.dataset.section!, el.closest<HTMLElement>('[data-entry]')!.dataset.entry!)
        : el.dataset.item!;
      if (heading && items.has(id)) return;
      const original = items.get(id)?.text ?? el.dataset.orig ?? el.textContent ?? '';
      const p = pendingByItem.get(id);
      if (p) {
        if (el.dataset.pid !== p.id) {
          if (heading) el.dataset.orig = original;
          el.innerHTML = proposalHtml(p, items, heading);
          el.dataset.pid = p.id;
        }
      } else if (el.dataset.pid) {
        el.textContent = original;
        delete el.dataset.pid;
      }
      el.classList.toggle('dym-prop', !!p);
      el.classList.toggle('dym-risky', !!p?.addsClaims);
      if (heading) return;
      const a = byId.get(id);
      el.classList.toggle('dym-checked', !!a && !p);
      if (a?.comment && !p) el.setAttribute('data-note', a.comment);
      else el.removeAttribute('data-note');
      if (!p) {
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        el.setAttribute('aria-pressed', String(!!a));
      } else {
        el.removeAttribute('role');
        el.removeAttribute('tabindex');
        el.removeAttribute('aria-pressed');
      }
    });
  }, [annotations, pendingByItem, items]);

  const onFrameLoad = useCallback(
    (doc: Document) => {
      docRef.current = doc;
      doc.documentElement.dataset.theme = 'light';
      const style = doc.createElement('style');
      style.textContent = tokensCss + PREVIEW_STYLE;
      doc.head.appendChild(style);
      const activate = (target: Element) => {
        const h = handlers.current;
        const btn = target.closest<HTMLElement>('button[data-act]');
        if (btn) {
          const pid = btn.dataset.pid!;
          const act = btn.dataset.act;
          if (act === 'accept') void h.ws.accept(pid);
          else if (act === 'reject') void h.ws.reject(pid);
          else if (act === 'edit') {
            const p = [...h.pendingByItem.values()].find((x) => x.id === pid);
            void h.dialogs
              .prompt({
                title: '고쳐서 수락',
                body: p ? `원래 문장: ${p.before}` : undefined,
                label: '수락할 문장',
                initial: p?.after ?? '',
                action: '이 문장으로 수락',
              })
              .then((text) => {
                if (text) void h.ws.accept(pid, text);
              });
          }
          return;
        }
        const el = target.closest<HTMLElement>('[data-item]');
        const id = el?.dataset.item;
        if (!id || h.pendingByItem.has(id)) return;
        void h.ws.toggleCheck(id);
      };
      doc.addEventListener('click', (ev) => activate(ev.target as Element));
      doc.addEventListener('keydown', (ev) => {
        const t = ev.target as HTMLElement;
        if ((ev.key === 'Enter' || ev.key === ' ') && t.matches('[data-item][role="button"]')) {
          ev.preventDefault();
          activate(t);
        }
      });
      paint();
    },
    [paint],
  );

  useEffect(paint, [paint]);

  const downloadPdf = async () => {
    if (!record || busy) return;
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
      <div className="dym-stack">
        <div className="hk-page-header">
          <div className="hk-page-header__text">
            <h1>이력서</h1>
          </div>
        </div>
        <div className="hk-empty hk-panel">
          <Icon name="file" />
          <h2 className="hk-empty__title">아직 이력서가 없습니다</h2>
          <p className="hk-empty__desc">포트폴리오에서 만들거나 가져오세요.</p>
          <div className="hk-empty__actions">
            <a className="hk-btn" href={href('profile')}>
              포트폴리오에서 만들기
            </a>
          </div>
        </div>
      </div>
    );
  }

  const risky = pending.filter((p) => p.addsClaims).length;

  return (
    <div className="dym-stack">
      <div className="hk-page-header">
        <div className="hk-page-header__text">
          <h1>{record?.title ?? '이력서'}</h1>
          {ws.job && (
            <p className="hk-page-header__desc">
              <a href={href('jobs', ws.job.id)}>
                {ws.job.company} {ws.job.title} 공고
              </a>
              에 맞춰 다듬는 중입니다.{' '}
              <button className="hk-btn hk-btn--ghost hk-btn--sm dym-inline-btn" type="button" onClick={onClearJob}>
                공고 선택 해제
              </button>
            </p>
          )}
        </div>
        <div className="hk-page-header__actions">
          {record && (
            <a className="hk-btn" href={href('resume', `edit/${record.id}`, ws.loadedDocument?.jobId)}>
              내용 편집
            </a>
          )}
          {list && list.length > 1 && (
            <button className="hk-btn" type="button" aria-haspopup="dialog" onClick={() => setChoosingDocument(true)}>
              문서 바꾸기
            </button>
          )}
          <button className="hk-btn" type="button" onClick={() => setPicking(true)} disabled={!record}>
            <Icon name="file" small />
            레이아웃
          </button>
          <button
            className={record?.hasSubmissionPdf ? 'hk-btn' : 'hk-btn hk-btn--primary'}
            type="button"
            onClick={() => void downloadPdf()}
            disabled={!record}
            aria-busy={busy || undefined}
          >
            <Icon name="download" small />
            {record?.hasSubmissionPdf ? '편집본 PDF' : 'PDF 내려받기'}
          </button>
          {record?.hasSubmissionPdf && (
            <a className="hk-btn hk-btn--primary" href={`/api/resumes/${encodeURIComponent(record.id)}/submission-pdf`} download>
              <Icon name="download" small /> 제출용 PDF
            </a>
          )}
        </div>
      </div>

      {choosingDocument && list && <ResumePicker list={list} current={record?.id} onClose={() => setChoosingDocument(false)} />}

      {ws.error && <ErrorBanner message={ws.error} onClose={() => ws.setError(null)} />}

      {pending.length > 0 && (
        <Banner
          tone="warning"
          title={`AI 제안 ${pending.length}건${risky > 0 ? ` · 확인 필요 ${risky}건` : ''}`}
          actions={
            <>
              <button className="hk-btn hk-btn--sm" type="button" onClick={() => void ws.acceptSafe()} disabled={pending.length === risky}>
                확인 필요 없는 제안 모두 수락
              </button>
              <button className="hk-btn hk-btn--sm hk-btn--ghost" type="button" onClick={() => void ws.rejectAll()}>
                모두 거절
              </button>
            </>
          }
        >
          {record?.hasSubmissionPdf && <p>수락한 수정은 편집본 PDF에 반영됩니다. 기존 제출용 PDF는 그대로 유지됩니다.</p>}
        </Banner>
      )}

      {record ? (
        <ResumePaper html={html} title="이력서 미리보기. 문장을 누르면 체크합니다." onLoad={onFrameLoad} />
      ) : (
        <section className="hk-panel" aria-label="이력서 불러오는 중">
          <div className="hk-stack hk-gap-2" aria-hidden="true">
            <span className="hk-skeleton dym-w-40" />
            <span className="hk-skeleton dym-w-90" />
            <span className="hk-skeleton dym-w-70" />
          </div>
          <p className="hk-msg__status">
            <span className="hk-spinner" aria-hidden="true" />
            이력서를 불러오고 있습니다
          </p>
        </section>
      )}

      {/* 문장을 누를 때 종이가 밀리지 않도록 패널은 종이 아래에 둔다. */}
      {annotations.length > 0 && (
        <section className="hk-panel" aria-labelledby="notes-title">
          <div className="hk-panel__header">
            <h2 className="hk-panel__title" id="notes-title">
              체크한 문장 {annotations.length}곳
            </h2>
          </div>
          <ul className="dym-notes">
            {annotations.map((a) => (
              <NoteRow
                key={a.itemId}
                itemId={a.itemId}
                text={items.get(a.itemId)?.text ?? '삭제된 문장'}
                comment={a.comment}
                onSave={(c) => void ws.saveComment(a.itemId, c)}
                onRemove={() => void ws.toggleCheck(a.itemId)}
              />
            ))}
          </ul>
        </section>
      )}
      {record && (
        <TemplateDialog
          open={picking}
          data={record.data}
          current={current}
          saving={savingTemplate}
          onPick={(t) => void chooseTemplate(t)}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}

function ResumePicker({ list, current, onClose }: { list: ResumeSummary[]; current?: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const searchId = useId();
  const [query, setQuery] = useState('');
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = list.filter((item) => words.every((word) => `${item.title} ${item.documentType}`.toLocaleLowerCase().includes(word)));

  useEffect(() => {
    dialog.current?.showModal();
    search.current?.focus();
  }, []);

  return (
    <dialog ref={dialog} className="hk-dialog dym-resume-picker" aria-labelledby={titleId} onClose={onClose}>
      <div className="hk-dialog__header">
        <h2 className="hk-dialog__title" id={titleId}>
          문서 바꾸기
        </h2>
        <button className="hk-btn hk-btn--icon" type="button" aria-label="닫기" onClick={() => dialog.current?.close()}>
          <Icon name="x" />
        </button>
      </div>
      <div className="hk-dialog__body hk-stack">
        <label className="hk-field" htmlFor={searchId}>
          <span className="hk-label">문서 검색</span>
          <input ref={search} className="hk-input" id={searchId} type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        {matches.length ? (
          <ul className="hk-list" aria-label="문서 검색 결과">
            {matches.map((item) => (
              <li className="hk-list__item" key={item.id}>
                <div className="hk-list__main">
                  <a
                    className="hk-list__title"
                    href={href('resume', item.id)}
                    aria-current={item.id === current ? 'page' : undefined}
                    onClick={() => dialog.current?.close()}
                  >
                    {item.title}
                  </a>
                  <span className="hk-list__meta">{item.documentType}</span>
                </div>
                {item.id === current && <span className="hk-badge">열린 문서</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="hk-text-ui hk-text-muted" role="status">
            검색어와 일치하는 문서가 없습니다.
          </p>
        )}
      </div>
    </dialog>
  );
}

function TemplateDialog({
  open,
  data,
  current,
  saving,
  onPick,
  onClose,
}: {
  open: boolean;
  data: import('../shared/resume.js').Resume;
  current: TemplateId;
  saving: TemplateId | null;
  onPick: (t: TemplateId) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog className="dym-modal dym-templates" ref={ref} aria-labelledby="tpl-title" onClose={onClose}>
      <div className="dym-templates__head">
        <h2 id="tpl-title">레이아웃</h2>
        <button className="dym-round" type="button" aria-label="닫기" onClick={() => ref.current?.close()}>
          <Icon name="x" />
        </button>
      </div>
      <ul className="dym-templates__grid">
        {TEMPLATES.map((t) => (
          <li key={t.id}>
            <button
              className="dym-template"
              type="button"
              aria-pressed={t.id === current}
              aria-busy={saving === t.id || undefined}
              disabled={!!saving}
              onClick={() => onPick(t.id)}
            >
              <span className="dym-template__paper">
                <PaperThumb data={data} template={t.id} />
              </span>
              <span className="dym-template__name">
                {t.name}
                {t.id === current && <Icon name="check" small />}
              </span>
              <span className="dym-template__desc">{t.desc}</span>
            </button>
          </li>
        ))}
      </ul>
    </dialog>
  );
}
