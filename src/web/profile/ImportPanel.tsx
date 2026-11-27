// 가져오기: 이력서 글을 붙여 넣으면 AI가 구조화하고, 미리보기를 확인한 뒤 새 이력서로 저장한다. JSON 파일도 받는다.
import { useMemo, useRef, useState } from 'react';
import { renderResumeHtml } from '../../shared/render.js';
import type { Resume, ResumeRecord } from '../../shared/resume.js';
import { ApiError, profileApi } from './profileApi';

const MAX_FILE = 900 * 1024;

interface Props {
  onSaved: (record: ResumeRecord) => void;
  onCancel: () => void;
}

export function ImportPanel({ onSaved, onCancel }: Props) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<Resume | null>(null);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState<'ai' | 'file' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aiMissing, setAiMissing] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);

  const html = useMemo(() => (preview ? renderResumeHtml(preview, { fontBase: '/fonts/' }) : ''), [preview]);

  const showPreview = (data: Resume, fallbackTitle: string) => {
    setPreview(data);
    setTitle(data.basics.name ? `${data.basics.name} 이력서` : fallbackTitle);
  };

  const fromText = async () => {
    setBusy('ai');
    setError(null);
    setAiMissing(null);
    try {
      const { data } = await profileApi.importText(text);
      showPreview(data, '가져온 이력서');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setAiMissing(e.message);
      else setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const fromFile = async (file: File) => {
    setError(null);
    if (file.size > MAX_FILE) {
      setError('파일이 너무 큽니다. 900KB 이하의 JSON 파일을 골라 주세요.');
      return;
    }
    setBusy('file');
    try {
      const raw = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(new Error('파일을 읽지 못했습니다.'));
        reader.readAsText(file, 'utf-8');
      });
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error('JSON 파일이 아닙니다.');
      }
      // 이력서 데이터 그대로이거나, {title, data} 형태의 레코드도 받는다.
      const rec = parsed as { version?: unknown; data?: unknown; title?: unknown };
      const data = rec && rec.version === undefined && rec.data ? rec.data : parsed;
      const res = await profileApi.importJson(data);
      showPreview(res.data, file.name.replace(/\.json$/i, '') || '가져온 이력서');
      if (typeof rec?.title === 'string' && rec.title.trim()) setTitle(rec.title.trim());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const save = async () => {
    if (!preview || !title.trim()) return;
    setBusy('save');
    setError(null);
    try {
      onSaved(await profileApi.create(title.trim(), preview));
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  const fit = () => {
    const doc = frame.current?.contentDocument;
    if (!doc || !frame.current) return;
    const apply = () => frame.current && (frame.current.style.height = `${doc.documentElement.scrollHeight}px`);
    apply();
    doc.fonts?.ready.then(apply);
  };

  return (
    <div className="pf-import">
      <div className="pf-import-head">
        <h2>이력서 가져오기</h2>
        <span className="spacer" />
        <button className="btn" onClick={onCancel}>
          닫기
        </button>
      </div>
      {error && (
        <div className="pf-alert pf-alert-error" role="alert">
          {error}
        </div>
      )}

      {!preview ? (
        <>
          <section className="pf-card">
            <h3>글로 붙여 넣기</h3>
            <p className="muted small">
              워드, 한글, PDF, 채용 사이트의 이력서 내용을 복사해 붙여 넣으세요. AI가 원문 그대로 섹션과 문장으로 나눕니다. 결과는 저장 전에 미리 볼 수 있습니다.
            </p>
            {aiMissing && (
              <div className="pf-alert pf-alert-warn" role="status">
                <strong>AI가 아직 연결되지 않았습니다.</strong>
                <span>{aiMissing}</span>
                <span className="muted small">AI 없이도 아래 JSON 파일 가져오기나 “새 이력서”로 직접 입력할 수 있습니다.</span>
              </div>
            )}
            <textarea
              className="pf-paste"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={'홍길동\n백엔드 개발자\n\n경력\n주식회사 예시 · 백엔드 개발자 · 2022.03 – 현재\n- 정산 시스템 개발 및 운영\n…'}
            />
            <div className="pf-actions">
              <span className="muted small">{text.length.toLocaleString('ko-KR')}자</span>
              <span className="spacer" />
              <button className="btn primary" onClick={fromText} disabled={!text.trim() || busy !== null}>
                {busy === 'ai' ? 'AI가 정리하는 중… (최대 몇 분)' : 'AI로 정리하기'}
              </button>
            </div>
          </section>

          <section className="pf-card">
            <h3>JSON 파일</h3>
            <p className="muted small">등용문에서 내보낸 이력서 JSON 파일을 불러옵니다.</p>
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              disabled={busy !== null}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void fromFile(f);
              }}
            />
          </section>
        </>
      ) : (
        <>
          <div className="pf-card pf-save-bar">
            <label className="pf-grow">
              이력서 이름
              <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
            </label>
            <button className="btn" onClick={() => setPreview(null)} disabled={busy === 'save'}>
              다시 하기
            </button>
            <button className="btn primary" onClick={save} disabled={!title.trim() || busy === 'save'}>
              {busy === 'save' ? '저장 중…' : '새 이력서로 저장'}
            </button>
          </div>
          <p className="muted small pf-note">미리보기입니다. 저장한 뒤 왼쪽 목록에서 고칠 수 있습니다. 빠진 내용이나 잘못 옮긴 곳이 없는지 원문과 비교해 보세요.</p>
          <div className="pf-preview">
            <iframe ref={frame} className="page-frame" title="가져온 이력서 미리보기" srcDoc={html} onLoad={fit} sandbox="allow-same-origin" />
          </div>
        </>
      )}
    </div>
  );
}
