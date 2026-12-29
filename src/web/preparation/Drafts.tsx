import { agentMode } from '../agentMode';
import { draftWithEdits } from '../../shared/draftEdits';
import { DraftInspection } from './DraftInspection';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DRAFT_NAMES,
  essayIssues,
  type DraftCheckpoint,
  type RestoredDraft,
  type DraftKind,
  type DraftPreview,
  type SourceChange,
} from '../../shared/preparation';
import { request } from '../api';
import { aiApi, type ProviderView } from '../aiApi';
import { errorMessage } from '../jobs/api';
import { ErrorBanner } from '../ui/parts';
import { href } from '../ui/route';
import { toast } from '../ui/hk';
import { useDialogs } from '../ui/dialogs';
import { draftSession } from './draftSession';
import { DraftPdf } from './DraftPdf';
import './preparation.css';

interface ModelSelection {
  provider: string;
  model: string;
}

function ModelChoice({
  provider,
  model,
  onChange,
  review = false,
}: ModelSelection & { onChange: (provider: string, model: string) => void; review?: boolean }) {
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof aiApi.models>>>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    aiApi
      .providers()
      .then((all) => {
        if (active) setProviders(all.filter((p) => p.enabled));
      })
      .catch(() => {
        if (active) setError('AI 연결 목록을 불러오지 못했습니다.');
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    setCatalog(undefined);
    if (provider)
      aiApi
        .models(provider)
        .then((next) => {
          if (active) setCatalog(next);
        })
        .catch(() => {
          if (active) setError('모델 목록이 없어 기본 모델로 진행합니다.');
        });
    return () => {
      active = false;
    };
  }, [provider]);
  const fields = (
    <>
      <div className="hk-cluster">
        <label className="hk-field">
          <span className="hk-label">{review ? '검토용 AI' : '작성 방식'}</span>
          <span className="hk-select">
            <select
              value={provider}
              onChange={(e) => {
                setError('');
                onChange(e.target.value, '');
              }}
            >
              <option value="">{review ? '기본 검토만 사용' : '내 기록만 사용'}</option>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                  {!review && '로 다듬기'}
                </option>
              ))}
            </select>
          </span>
        </label>
        {provider && (
          <label className="hk-field">
            <span className="hk-label">{review ? '검토 모델' : 'AI 모델'}</span>
            <span className="hk-select">
              <select value={model} onChange={(e) => onChange(provider, e.target.value)}>
                <option value="">기본 모델{catalog?.current ? ` · ${catalog.current}` : ''}</option>
                {catalog?.options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </span>
          </label>
        )}
      </div>
      {error && <p className="hk-text-warning">{error}</p>}
      {provider && !review && (
        <p className="hk-text-muted">
          초안을 만들 때 공고와 관련 경력, 작성 문항을 선택한 AI에 보냅니다. 경력 코멘트와 기본 정보는 제외합니다. 초안에서 AI 검토를 따로 요청할 수 있습니다.
        </p>
      )}
    </>
  );
  if (!review) return fields;
  if (!providers.length && !error && !provider) return null;
  const label = providers.find((p) => p.id === provider)?.label ?? provider;
  const selected = catalog?.options.find((o) => o.id === model)?.label ?? (model || '기본 모델');
  return (
    <details>
      <summary>{provider ? `AI 검토 모델 · ${label} · ${selected}` : 'AI 검토 모델 선택'}</summary>
      {fields}
    </details>
  );
}

interface DraftProps {
  jobId: string;
  initial?: SourceChange;
  checkpoint: DraftCheckpoint | null;
  restored?: RestoredDraft;
  onCheckpoint: (value: DraftCheckpoint | null) => void;
  onDirty: (dirty: boolean) => void;
  onSaved: () => Promise<void>;
  onClose: () => void;
}
export function Drafts({ jobId, initial, checkpoint, restored, onCheckpoint, onDirty, onSaved, onClose }: DraftProps) {
  const dialogs = useDialogs();
  const savedQuestions = restored?.preview.documents.find((d) => d.kind === 'essay');
  const recovered = savedQuestions?.data.sections.flatMap((section) =>
    section.entries.map((e) => ({ question: e.title, limit: savedQuestions.sources[e.id]?.limit ?? 1000 })),
  );
  const defaults = recovered?.length ? recovered : initial?.questions;
  const [revision, setRevision] = useState(restored?.revision);
  const [stale, setStale] = useState(restored?.stale ?? false);
  const [saved, setSaved] = useState(restored?.edits);
  const [active, setActive] = useState<DraftKind>('essay');
  const url = `/api/preparation/${encodeURIComponent(jobId)}`;
  const [kinds, setKinds] = useState<DraftKind[]>(restored?.preview.documents.map((d) => d.kind) ?? [initial?.kind ?? 'resume']);
  const [questions, setQuestions] = useState(() => (defaults?.length ? defaults : [{ question: '', limit: 1000 }]).map((q, i) => ({ ...q, key: i })));
  const nextQuestion = useRef(questions.length);
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [reviewModel, setReviewModel] = useState<ModelSelection>({ provider: '', model: '' });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<DraftPreview | undefined>(restored?.preview);
  const [edits, setEdits] = useState<Record<string, string>>(restored?.edits ?? {});
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  const token = preview?.token;
  const session = useMemo(() => (token ? draftSession(url, token) : undefined), [url, token]);
  useEffect(() => session?.connect(), [session]);
  const [expiring, setExpiring] = useState(false);
  useEffect(() => {
    setExpiring(false);
    if (!token || revision) return;
    const timer = window.setTimeout(() => setExpiring(true), 25 * 60 * 1000);
    return () => window.clearTimeout(timer);
  }, [token, revision]);
  const dirty = !!preview && JSON.stringify(saved ?? {}) !== JSON.stringify(edits);
  const pending =
    dirty ||
    (!!preview && !revision && provider !== '') ||
    (!revision && kinds.includes('essay') && questions.some((q) => q.question.trim()) && !initial && !restored);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    onDirty(pending);
    if (!pending) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      onDirty(false);
    };
  }, [pending, onDirty]);
  useEffect(() => {
    if (token) top.current?.scrollIntoView({ block: 'start' });
  }, [token]);
  async function leave(configure = false) {
    if (
      (dirty || (!preview && pending)) &&
      !(await dialogs.confirm({
        title: '저장하지 않은 내용을 버릴까요?',
        body: '계속 편집하려면 취소하세요. 임시 저장한 내용은 남습니다.',
        action: '변경 내용 버리기',
        danger: true,
      }))
    )
      return;
    if (!configure) {
      onClose();
      return;
    }
    setPreview(undefined);
    setError('');
    setSaved(undefined);
    setRevision(undefined);
    setStale(false);
    setEdits({});
    top.current?.scrollIntoView({ block: 'start' });
  }
  async function keep(close = false) {
    if (!session || busy) return;
    if (
      checkpoint &&
      !revision &&
      !(await dialogs.confirm({
        title: '기존 임시 초안을 바꿀까요?',
        body: '이 공고에는 한 묶음만 임시 저장할 수 있습니다. 이전 초안의 수정 내용이 사라집니다.',
        action: '교체하고 저장',
        danger: true,
      }))
    )
      return;
    setError('');
    setBusy('임시 저장하고 있습니다.');
    try {
      const response = await session.post('checkpoint', { edits, revision: revision ?? checkpoint?.revision }, revision);
      const value: DraftCheckpoint = await response.json();
      setRevision(value.revision);
      setStale(value.stale);
      setSaved(edits);
      onCheckpoint(value);
      toast('임시 저장했습니다. 이 공고에서 이어 쓸 수 있습니다.');
      if (close) onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy('');
    }
  }

  async function create() {
    if (kinds.includes('essay') && questions.some((q) => !Number.isInteger(q.limit) || q.limit < 1 || q.limit > 5000)) {
      setError('문항마다 최대 글자 수를 1자에서 5,000자 사이로 입력해 주세요.');
      return;
    }
    const controller = new AbortController();
    current.current = controller;
    setBusy('초안을 작성하고 있습니다.');
    setError('');
    try {
      const filled = questions.filter((q) => q.question.trim()).map(({ question, limit }) => ({ question, limit }));
      const body = {
        kinds,
        questions: !kinds.includes('essay') ? [] : filled.length ? filled : [{ question: '지원 직무와 관련된 경험과 기여', limit: questions[0].limit }],
        providerId: provider || undefined,
        model: model || undefined,
      };
      const next = await request<DraftPreview>(`${url}/preview`, { method: 'POST', body: JSON.stringify(body), signal: controller.signal });
      if (!controller.signal.aborted) {
        setPreview(next);
        setReviewModel({ provider, model });
        setEdits({});
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err));
    } finally {
      setBusy('');
    }
  }
  async function save() {
    if (!session || busy) return;
    setBusy('공고에 새 문서를 연결하고 있습니다.');
    setError('');
    try {
      const response = await session.post('save', { edits, revision }, revision);
      const result: { ids: string[] } = await response.json();
      setPreview(undefined);
      if (revision) onCheckpoint(null);
      toast(`새 서류 ${result.ids.length}건을 저장했습니다.`);
      try {
        await onSaved();
        onClose();
      } catch {
        setError('저장했습니다. 목록을 보려면 공고를 다시 열어 주세요.');
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy('');
    }
  }
  const documents = useMemo(() => preview?.documents.map((doc) => draftWithEdits(doc, edits)), [preview, edits]);
  const currentDoc = documents?.find((d) => d.kind === active) ?? documents?.[0];
  const issues = documents?.flatMap(essayIssues) ?? [];
  const hasBlank = Object.values(edits).some((v) => !v.trim());
  return (
    <div className="dym-preparation hk-stack hk-gap-3 hk-text-ui" ref={top}>
      <div className="hk-cluster dym-draft-heading">
        <strong>{documents ? '초안 검토' : initial ? '변경된 경력으로 새 문서 준비' : '공고에 맞춰 서류 준비'}</strong>
        {documents && (
          <span className="hk-text-muted" role="status">
            {dirty ? '저장하지 않은 변경이 있습니다.' : revision ? '임시 저장됨' : '30분 후 만료됩니다. 이어 쓰려면 임시 저장하세요.'}
          </span>
        )}
        {documents && (
          <button className="hk-btn hk-btn--sm" disabled={!!busy || (!!revision && !dirty) || stale} type="button" onClick={() => void keep()}>
            임시 저장
          </button>
        )}
      </div>
      {expiring && !revision && (
        <p className="hk-text-warning" role="alert">
          미리보기는 만든 뒤 30분까지만 유지됩니다. 이어서 편집하려면 지금 임시 저장하세요.
        </p>
      )}
      {stale && (
        <p className="hk-text-warning" role="alert">
          공고나 경력 정보가 바뀌었습니다. 이전 초안은 참고용으로 열었습니다. 「다시 구성」으로 최신 기록을 사용하세요.
        </p>
      )}

      {!documents ? (
        <fieldset className="hk-stack hk-gap-3" disabled={!!busy}>
          <div className="hk-cluster">
            {(Object.keys(DRAFT_NAMES) as DraftKind[]).map((kind) => (
              <label key={kind} className="hk-check">
                <input
                  type="checkbox"
                  checked={kinds.includes(kind)}
                  onChange={(e) => setKinds(e.target.checked ? [...kinds, kind] : kinds.filter((k) => k !== kind))}
                />
                {DRAFT_NAMES[kind]}
              </label>
            ))}
          </div>
          <p className="hk-text-muted">공고와 관련된 기록을 자동으로 고릅니다. 저장하면 선택한 유형의 새 문서가 생기며 기존 문서는 유지됩니다.</p>
          {kinds.includes('essay') && (
            <>
              <p>자기소개서 문항을 비워 두면 직무 관련 경험을 정리합니다. 글자 수는 공백을 포함합니다.</p>
              {questions.map((q, i) => (
                <div className="dym-preparation__question" key={q.key}>
                  <label className="hk-field">
                    <span className="hk-label">문항 {i + 1}</span>
                    <input
                      className="hk-input"
                      maxLength={500}
                      value={q.question}
                      onChange={(e) => setQuestions(questions.map((v, n) => (n === i ? { ...v, question: e.target.value } : v)))}
                    />
                  </label>
                  <label className="hk-field">
                    <span className="hk-label">최대 글자 수</span>
                    <input
                      type="number"
                      className="hk-input"
                      min={1}
                      max={5000}
                      value={q.limit || ''}
                      onChange={(e) => setQuestions(questions.map((v, n) => (n === i ? { ...v, limit: Number(e.target.value) } : v)))}
                    />
                  </label>
                  {questions.length > 1 && (
                    <button type="button" className="hk-btn hk-btn--sm" onClick={() => setQuestions(questions.filter((_, n) => n !== i))}>
                      문항 삭제
                    </button>
                  )}
                </div>
              ))}
              {questions.length < 8 && (
                <div>
                  <button
                    type="button"
                    className="hk-btn hk-btn--sm"
                    onClick={() => setQuestions([...questions, { question: '', limit: 1000, key: nextQuestion.current++ }])}
                  >
                    문항 추가
                  </button>
                </div>
              )}
            </>
          )}
          {!agentMode && (
            <ModelChoice
              provider={provider}
              model={model}
              onChange={(p, m) => {
                setProvider(p);
                setModel(m);
              }}
            />
          )}
        </fieldset>
      ) : (
        <>
          {currentDoc && session && (
            <DraftPdf
              render={(input, signal) => session.post('pdf', input, revision, signal)}
              documents={documents}
              active={currentDoc.kind}
              select={setActive}
              edits={edits}
            />
          )}
          {currentDoc && session && (
            <>
              {!agentMode && (
                <fieldset disabled={!!busy || stale}>
                  <ModelChoice review {...reviewModel} onChange={(provider, model) => setReviewModel({ provider, model })} />
                </fieldset>
              )}
              <DraftInspection
                kind={currentDoc.kind}
                session={session}
                revision={revision}
                edits={edits}
                disabled={!!busy || stale || hasBlank}
                {...reviewModel}
              />
            </>
          )}
          {preview?.warnings.map((w) => (
            <p key={w} className="hk-text-warning">
              {w}
            </p>
          ))}
          {documents
            .filter((doc) => doc === currentDoc)
            .map((doc) => (
              <fieldset disabled={!!busy || stale} className="dym-preparation__document hk-stack hk-gap-2" key={doc.kind}>
                <legend>
                  {doc.title} · {Object.keys(doc.sources).length}개 항목
                </legend>

                <p className="hk-text-muted">
                  {[doc.data.basics.name, doc.data.basics.headline, doc.data.basics.email, doc.data.basics.phone, ...doc.data.basics.links]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                {doc.data.sections.map((section) => (
                  <div className="hk-stack hk-gap-3" key={section.id}>
                    {section.title !== doc.documentType && <strong>{section.title}</strong>}
                    {section.entries.map((entry) => {
                      const source = doc.sources[entry.id]!;
                      const items = entry.text ? [entry.text, ...entry.bullets] : entry.bullets;
                      const title = doc.kind !== 'essay' && section.kind === 'projects';
                      return (
                        <div key={entry.id} className="hk-stack hk-gap-2" id={`draft-entry-${entry.id}`} tabIndex={-1}>
                          <div>
                            {title ? (
                              <label className="hk-field">
                                <span className="hk-label">프로젝트 제목</span>
                                <input
                                  id={`draft-field-${entry.id}`}
                                  className="hk-input"
                                  type="text"
                                  value={entry.title}
                                  maxLength={200}
                                  onChange={(event) => setEdits({ ...edits, [entry.id]: event.target.value })}
                                />
                              </label>
                            ) : (
                              <strong>{entry.title}</strong>
                            )}{' '}
                            {entry.subtitle} {entry.period} {source.rewritten && <span className="hk-badge">AI 수정</span>}
                          </div>
                          {doc.kind === 'essay' && !source.rewritten && entry.text && edits[entry.text.id] === undefined && (
                            <span className="hk-text-warning">경력 원문입니다. 문항에 맞게 답변을 작성해 주세요.</span>
                          )}
                          {items.map((b, i) => (
                            <textarea
                              key={b.id}
                              id={`draft-field-${b.id}`}
                              className="hk-textarea"
                              aria-label={`${entry.title} 문장 ${i + 1}`}
                              rows={entry.text ? 5 : 2}
                              maxLength={10000}
                              value={edits[b.id] ?? b.text}
                              onChange={(e) => setEdits({ ...edits, [b.id]: e.target.value })}
                            />
                          ))}
                          {source.limit && (
                            <span className="hk-text-muted">
                              {Array.from(entry.text?.text.trim() ?? '').length} / {source.limit}자
                            </span>
                          )}
                          {entry.connections?.map((c) => (
                            <p key={JSON.stringify(c)} className="hk-text-muted">
                              {c.from} → {c.label} → {c.to}
                            </p>
                          ))}
                          <details>
                            <summary>근거 · {source.name}</summary>
                            <p>{source.detail || source.name}</p>
                          </details>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </fieldset>
            ))}
          {issues.map((issue) => (
            <p key={issue} className="hk-text-warning" role="alert">
              {issue}
            </p>
          ))}
          {issues.length > 0 && currentDoc?.kind !== 'essay' && (
            <div>
              <button
                type="button"
                className="hk-btn hk-btn--sm"
                onClick={() => {
                  setActive('essay');
                  top.current?.scrollIntoView({ block: 'start' });
                }}
              >
                자기소개서 수정
              </button>
            </div>
          )}
          {hasBlank && <p className="hk-text-warning">빈 문장을 채워 주세요.</p>}
        </>
      )}
      {error && (
        <>
          <ErrorBanner message={error} onClose={() => setError('')} />
          {(error.includes('경력 기록이 없') || error.includes('공고에 맞는 기록')) && <a href={href('profile')}>포트폴리오 열기</a>}
        </>
      )}
      {busy && <p role="status">{busy}</p>}
      <div className={documents ? 'hk-cluster dym-draft-actions' : 'hk-cluster'}>
        {documents ? (
          <button
            className="hk-btn hk-btn--primary hk-btn--sm"
            type="button"
            disabled={!!busy || !!issues.length || hasBlank || stale}
            onClick={() => void save()}
          >
            새 문서 {documents.length}건 저장
          </button>
        ) : (
          <button className="hk-btn hk-btn--primary hk-btn--sm" type="button" disabled={!!busy || !kinds.length} onClick={() => void create()}>
            초안 만들기
          </button>
        )}
        {documents && dirty && !stale && (
          <button className="hk-btn hk-btn--sm" type="button" disabled={!!busy} onClick={() => void keep(true)}>
            임시 저장 후 닫기
          </button>
        )}
        {documents && (
          <button className="hk-btn hk-btn--sm" type="button" disabled={!!busy} onClick={() => void leave(true)}>
            다시 구성
          </button>
        )}
        <button className="hk-btn hk-btn--ghost hk-btn--sm" type="button" disabled={!!busy && !!preview} onClick={() => void leave()}>
          {documents && !revision ? '초안 버리기' : '닫기'}
        </button>
      </div>
    </div>
  );
}
