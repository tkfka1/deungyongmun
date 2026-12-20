import { useEffect, useState, useRef } from 'react';
import { essayIssues, type DocumentDraft, type DraftKind } from '../../shared/preparation';
import { collectItems } from '../../shared/resume';
import { errorMessage } from '../jobs/api';
import { Icon } from '../ui/Icon';

interface Props {
  render: (input: object, signal: AbortSignal) => Promise<Response>;
  documents: DocumentDraft[];
  edits: Record<string, string>;
  active: DraftKind;
  select: (kind: DraftKind) => void;
}
interface Result {
  input: string;
  pages: number;
  href: string;
  warnings: string[];
}

function payload(doc: DocumentDraft, edits: Props['edits']) {
  const changes: Record<string, string> = {};
  for (const id of collectItems(doc.data).keys()) if (edits[id] !== undefined) changes[id] = edits[id]!;
  return { kind: doc.kind, edits: changes };
}

async function inspect(render: Props['render'], input: object, signal: AbortSignal): Promise<Result> {
  const res = await render(input, signal);
  if (!res.headers.get('content-type')?.startsWith('application/pdf')) throw new Error('PDF를 만들지 못했습니다. 다시 시도하세요.');
  const pages = Number(res.headers.get('X-Pdf-Pages'));
  const warnings: string[] = JSON.parse(decodeURIComponent(res.headers.get('X-Pdf-Warnings') ?? '[]'));
  const file = await res.blob();
  signal.throwIfAborted();
  return { pages, warnings, input: JSON.stringify(input), href: URL.createObjectURL(file) };
}

export function DraftPdf({ render, documents, edits, active, select }: Props) {
  const [results, setResults] = useState<Partial<Record<DraftKind, Result>>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const controller = useRef<AbortController | null>(null);
  const links = useRef(new Map<DraftKind, string>());
  useEffect(() => {
    const files = links.current;
    return () => {
      controller.current?.abort();
      for (const value of files.values()) URL.revokeObjectURL(value);
      files.clear();
    };
  }, []);
  const doc = documents.find((d) => d.kind === active) ?? documents[0]!;
  const current = (item: DocumentDraft) => {
    const result = results[item.kind];
    return result?.input === JSON.stringify(payload(item, edits)) ? result : undefined;
  };
  const ready = current(doc);
  const invalid = documents.filter((d) => essayIssues(d).length || Object.values(payload(d, edits).edits).some((v) => !v.trim()));
  const waiting = [doc, ...documents.filter((d) => d !== doc)].filter((d) => !current(d) && !invalid.includes(d));
  const target = doc.kind === 'career' ? 7 : doc.kind === 'resume' ? 3 : undefined;
  async function check() {
    const ctrl = new AbortController();
    controller.current = ctrl;
    setError('');

    const errors: string[] = [];
    for (const item of waiting) {
      if (ctrl.signal.aborted) return;
      setBusy(`${item.documentType} PDF를 확인하고 있습니다.`);
      try {
        const result = await inspect(render, payload(item, edits), ctrl.signal);
        if (ctrl.signal.aborted) {
          URL.revokeObjectURL(result.href);
          return;
        }
        const old = links.current.get(item.kind);
        if (old) URL.revokeObjectURL(old);
        links.current.set(item.kind, result.href);
        setResults((prev) => ({ ...prev, [item.kind]: result }));
      } catch (e) {
        if (!ctrl.signal.aborted) errors.push(`${item.documentType} · ${errorMessage(e)}`);
      }
    }
    if (!ctrl.signal.aborted) {
      setBusy('');
      setError(errors.join(' '));
    }
  }

  return (
    <div className="hk-stack hk-gap-2 dym-draft-pdf">
      <div className="hk-cluster dym-draft-pdf__types" role="group" aria-label="검토할 서류">
        {documents.map((item) => {
          const result = current(item);
          return (
            <button className="hk-btn hk-btn--sm" type="button" key={item.kind} aria-pressed={doc === item} onClick={() => select(item.kind)}>
              {item.documentType}
              {result && (
                <span>
                  {result.pages}쪽{result.warnings.length ? ` · 확인 ${result.warnings.length}건` : ''}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="hk-cluster">
        {waiting.length > 0 && !busy && (
          <button className="hk-btn hk-btn--sm" type="button" onClick={() => void check()}>
            <Icon name="file" small />
            {results[doc.kind] || Object.keys(results).length ? '변경된 PDF 재검사' : 'PDF 분량 확인'}
          </button>
        )}
        {busy && (
          <p className="hk-text-muted" role="status">
            {busy}
          </p>
        )}
        {ready ? (
          <>
            <span role="status" className={target && ready.pages > target ? 'hk-text-warning' : 'hk-text-muted'}>
              {doc.documentType} {ready.pages}쪽{target ? ` / 목표 ${target}쪽` : ''}
            </span>
            <a href={ready.href} className="hk-btn hk-btn--sm" target="_blank" rel="noopener noreferrer">
              <Icon name="external" small />
              PDF 열기
            </a>
            <a className="hk-btn hk-btn--sm hk-btn--ghost" href={ready.href} download={`${doc.title.replace(/[\\/:*?"<>|]/g, '-')}.pdf`}>
              <Icon name="download" small />
              초안 PDF 받기
            </a>
          </>
        ) : (
          !busy &&
          !invalid.includes(doc) && (
            <span className="hk-text-muted">{results[doc.kind] ? '수정한 문장을 반영하려면 다시 검사하세요.' : '저장하기 전에 실제 PDF로 확인합니다.'}</span>
          )
        )}
      </div>
      {invalid.length > 0 && (
        <p className="hk-text-warning">{invalid.map((d) => d.documentType).join(', ')}의 입력 내용을 수정하면 PDF를 확인할 수 있습니다.</p>
      )}
      {ready?.warnings.map((w) => (
        <p key={w} className="hk-text-warning">
          {w}
        </p>
      ))}
      {error && (
        <p role="alert" className="hk-text-warning">
          {error}
        </p>
      )}
    </div>
  );
}
