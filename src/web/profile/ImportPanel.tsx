// 가져오기: 이력서 글을 붙여 넣으면 AI가 구조화하고, 미리보기를 확인한 뒤 새 이력서로 저장한다. JSON 파일도 받는다.
import { useMemo, useRef, useState } from 'react';
import { renderResumeHtml } from '../../shared/render.js';
import type { Resume, ResumeRecord } from '../../shared/resume.js';
import { Icon } from '../ui/Icon';
import { Banner, ErrorBanner, ResumePaper } from '../ui/parts';
import { href } from '../ui/route';
import { ApiError, profileApi } from './profileApi';

const MAX_FILE = 900 * 1024;

interface Props {
  error: string | null;
  onError: (message: string | null) => void;
  onSaved: (record: ResumeRecord) => void;
}

export function ImportPanel({ error, onError, onSaved }: Props) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<Resume | null>(null);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState<'ai' | 'file' | 'save' | null>(null);
  const [aiMissing, setAiMissing] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const html = useMemo(() => (preview ? renderResumeHtml(preview, { fontBase: '/fonts/' }) : ''), [preview]);

  const showPreview = (data: Resume, fallbackTitle: string) => {
    setPreview(data);
    setTitle(data.basics.name ? `${data.basics.name} 이력서` : fallbackTitle);
  };

  const fromText = async () => {
    setBusy('ai');
    onError(null);
    setAiMissing(null);
    try {
      const { data } = await profileApi.importText(text);
      showPreview(data, '가져온 이력서');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setAiMissing(e.message);
      else onError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const fromFile = async (file: File) => {
    onError(null);
    if (file.size > MAX_FILE) {
      onError('파일이 너무 큽니다. 900KB 이하의 JSON 파일을 골라 주세요.');
      return;
    }
    setBusy('file');
    try {
      const raw = await file.text().catch(() => {
        throw new Error('파일을 읽지 못했습니다. 다른 파일을 골라 주세요.');
      });
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error('JSON 파일이 아닙니다. 등용문에서 내보낸 .json 파일을 골라 주세요.');
      }
      // 이력서 데이터 그대로이거나, {title, data} 형태의 레코드도 받는다.
      const rec = parsed as { version?: unknown; data?: unknown; title?: unknown };
      const data = rec && rec.version === undefined && rec.data ? rec.data : parsed;
      const res = await profileApi.importJson(data);
      showPreview(res.data, file.name.replace(/\.json$/i, '') || '가져온 이력서');
      if (typeof rec?.title === 'string' && rec.title.trim()) setTitle(rec.title.trim());
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(null);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const save = async () => {
    if (!preview || !title.trim()) return;
    setBusy('save');
    onError(null);
    try {
      onSaved(await profileApi.create(title.trim(), preview));
    } catch (e) {
      onError((e as Error).message);
      setBusy(null);
    }
  };

  return (
    <>
      <div className="hk-page-header">
        <div className="hk-page-header__text">
          <h1>이력서 가져오기</h1>
          <p className="hk-page-header__desc">
            {preview ? '가져온 내용을 확인하고 새 이력서로 저장합니다.' : '이력서 글을 붙여 넣거나, 등용문에서 내보낸 JSON 파일을 불러옵니다.'}
          </p>
        </div>
        <div className="hk-page-header__actions">
          <a className="hk-btn" href={href('profile')}>
            목록으로
          </a>
        </div>
      </div>

      {error && <ErrorBanner message={error} onClose={() => onError(null)} />}

      {!preview ? (
        <>
          <section className="hk-panel" aria-labelledby="imp-text-title">
            <h2 className="hk-panel__title" id="imp-text-title">
              글로 붙여 넣기
            </h2>
            {aiMissing && (
              <Banner tone="warning" title="AI가 아직 연결되지 않았습니다">
                <p>{aiMissing}</p>
                <p>
                  <a href={href('settings')}>설정</a>에서 AI를 연결하거나, 아래 JSON 파일 가져오기나 「새 이력서」로 직접 입력할 수 있습니다.
                </p>
              </Banner>
            )}
            <div className="hk-field">
              <label className="hk-label" htmlFor="imp-text">
                이력서 내용
              </label>
              <textarea
                className="hk-textarea dym-tall"
                id="imp-text"
                value={text}
                aria-describedby="imp-text-help"
                onChange={(e) => setText(e.target.value)}
                placeholder={'홍길동\n백엔드 개발자\n\n경력\n주식회사 예시 · 백엔드 개발자 · 2022.03 – 현재\n- 정산 시스템 개발 및 운영'}
              />
              <p className="hk-help" id="imp-text-help">
                워드, 한글, PDF, 채용 사이트의 이력서를 복사해 붙여 넣어 주세요. AI가 원문 그대로 섹션과 문장으로 나누고, 저장하기 전에 미리 보여 줍니다. 지금{' '}
                {text.length.toLocaleString('ko-KR')}자입니다.
              </p>
            </div>
            <div className="hk-cluster">
              <button
                className="hk-btn hk-btn--primary"
                type="button"
                onClick={() => void fromText()}
                disabled={!text.trim() || (busy !== null && busy !== 'ai')}
                aria-busy={busy === 'ai' || undefined}
              >
                AI로 정리하기
              </button>
              {busy === 'ai' && (
                <p className="hk-msg__status">
                  <span className="hk-spinner" aria-hidden="true" />
                  AI가 정리하고 있습니다. 몇 분 걸릴 수 있습니다.
                </p>
              )}
            </div>
          </section>

          <section className="hk-panel" aria-labelledby="imp-json-title">
            <h2 className="hk-panel__title" id="imp-json-title">
              JSON 파일
            </h2>
            <p className="hk-text-ui hk-text-muted">「JSON 내보내기」로 저장한 이력서 파일을 불러옵니다. 900KB까지 받습니다.</p>
            <input
              ref={fileInput}
              className="hk-visually-hidden"
              id="imp-file"
              aria-label="JSON 파일"
              type="file"
              accept=".json,application/json"
              tabIndex={-1}
              disabled={busy !== null}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void fromFile(f);
              }}
            />
            <div>
              <button
                className="hk-btn"
                type="button"
                disabled={busy !== null && busy !== 'file'}
                aria-busy={busy === 'file' || undefined}
                onClick={() => fileInput.current?.click()}
              >
                <Icon name="upload" small />
                JSON 파일 고르기
              </button>
            </div>
          </section>
        </>
      ) : (
        <>
          <section className="hk-panel" aria-labelledby="imp-save-title">
            <h2 className="hk-panel__title" id="imp-save-title">
              새 이력서로 저장
            </h2>
            <div className="hk-field">
              <label className="hk-label" htmlFor="imp-title">
                이력서 이름
              </label>
              <input
                className="hk-input"
                id="imp-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={200}
                aria-describedby="imp-title-help"
              />
              <p className="hk-help" id="imp-title-help">
                빠진 내용이나 잘못 옮긴 곳이 없는지 아래 미리보기를 원문과 비교해 보세요. 저장한 뒤에도 고칠 수 있습니다.
              </p>
            </div>
            <div className="hk-cluster">
              <button
                className="hk-btn hk-btn--primary"
                type="button"
                onClick={() => void save()}
                disabled={!title.trim()}
                aria-busy={busy === 'save' || undefined}
              >
                새 이력서로 저장
              </button>
              <button className="hk-btn hk-btn--ghost" type="button" onClick={() => setPreview(null)} disabled={busy === 'save'}>
                다시 가져오기
              </button>
            </div>
          </section>
          <ResumePaper html={html} title="가져온 이력서 미리보기" sandbox="allow-same-origin" />
        </>
      )}
    </>
  );
}
