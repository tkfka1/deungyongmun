import { agentMode } from '../agentMode';
import { AgentRequest } from '../AgentRequest';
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
  documentType: string;
  error: string | null;
  onError: (message: string | null) => void;
  onSaved: (record: ResumeRecord) => void;
}

export function ImportPanel({ documentType, error, onError, onSaved }: Props) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<Resume | null>(null);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState<'ai' | 'file' | 'save' | null>(null);
  const [aiMissing, setAiMissing] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const html = useMemo(() => (preview ? renderResumeHtml(preview, { fontBase: '/fonts/' }) : ''), [preview]);

  const showPreview = (data: Resume, fallbackTitle: string) => {
    setPreview(data);
    setTitle(data.basics.name ? `${data.basics.name} ${documentType}` : fallbackTitle);
  };

  const fromText = async () => {
    setBusy('ai');
    onError(null);
    setAiMissing(null);
    try {
      const { data } = await profileApi.importText(text);
      showPreview(data, `가져온 ${documentType}`);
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
      showPreview(res.data, file.name.replace(/\.json$/i, '') || `가져온 ${documentType}`);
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
      onSaved(await profileApi.create(title.trim(), preview, documentType));
    } catch (e) {
      onError((e as Error).message);
      setBusy(null);
    }
  };

  return (
    <>
      <div className="hk-page-header">
        <div className="hk-page-header__text">
          <h1>{documentType} 가져오기</h1>
          <p className="hk-page-header__desc">
            {preview
              ? `가져온 내용을 확인하고 새 ${documentType}(으)로 저장합니다.`
              : agentMode
                ? '에이전트에 문서 정리를 요청하거나 등용문 JSON 파일을 불러옵니다.'
                : `${documentType} 내용을 붙여 넣거나, 등용문에서 내보낸 JSON 파일을 불러옵니다.`}
          </p>
        </div>
        <div className="hk-page-header__actions">
          <a className="hk-btn" href={href('resume', 'list')}>
            목록으로
          </a>
        </div>
      </div>

      {error && <ErrorBanner message={error} onClose={() => onError(null)} />}

      {!preview ? (
        <>
          {agentMode ? (
            <div className="hk-stack">
              <h2 className="hk-panel__title">파일이나 글에서 가져오기</h2>
              <p>요청을 복사한 뒤 Muse에 원본 파일이나 내용을 함께 보내세요.</p>
              <div>
                <AgentRequest
                  label="Muse에 문서 정리 요청"
                  task={`내가 제공한 자료를 원문에 충실하게 ${JSON.stringify(documentType)} 형식으로 정리해 줘. get_resume_format에 맞게 작성하고 내가 승인한 뒤 save_resume으로 새 문서를 만들어 줘. 기존 문서는 수정하지 마.`}
                />
              </div>
            </div>
          ) : (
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
                  {documentType} 내용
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
          )}

          <section className="hk-panel" aria-labelledby="imp-json-title">
            <h2 className="hk-panel__title" id="imp-json-title">
              JSON 파일
            </h2>
            <p className="hk-text-ui hk-text-muted">「JSON 내보내기」로 저장한 파일 (900KB까지)</p>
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
              새 {documentType}
              {documentType === '이력서' ? '로' : ' 문서로'} 저장
            </h2>
            <div className="hk-field">
              <label className="hk-label" htmlFor="imp-title">
                {documentType} 이름
              </label>
              <input className="hk-input" id="imp-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
            </div>
            <div className="hk-cluster">
              <button
                className="hk-btn hk-btn--primary"
                type="button"
                onClick={() => void save()}
                disabled={!title.trim()}
                aria-busy={busy === 'save' || undefined}
              >
                새 {documentType}
                {documentType === '이력서' ? '로' : ' 문서로'} 저장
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
