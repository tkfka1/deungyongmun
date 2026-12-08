import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CareerResumeSelection } from '../../shared/career.js';
import type { JobPosting } from '../../shared/job.js';
import { useDialogs } from '../ui/dialogs';
import { FormDialog } from '../ui/FormDialog';
import { Icon } from '../ui/Icon';
import { toast, withHk } from '../ui/hk';
import { Match } from '../ui/browse';
import { ErrorBanner } from '../ui/parts';
import { go, href } from '../ui/route';
import { errorMessage, jobsApi, type JobDetail, type JobListFilter } from './api';
import { CareerRecommendations } from './CareerRecommendations';
import { encodeJobCapture } from './jobCapture';
import { JobDocuments } from './JobDocuments';

export interface JobsViewProps {
  /** 주소(#/jobs/<id>)로 고른 공고 */
  selectedId: string | null;
  onResume: (resumeId: string) => void;
  /** 「이 공고에 맞춰 이력서 고치기」 → 이력서 화면으로 이동 */
}

const FILTERS: { id: JobListFilter; label: string }[] = [
  { id: 'all', label: '전체' },
  { id: 'new', label: '새 공고' },
  { id: 'saved', label: '저장' },
  { id: 'hidden', label: '숨김' },
];

const STATUS_LABEL: Record<JobPosting['status'], string> = {
  new: '새 공고',
  saved: '저장',
  hidden: '숨김',
};

interface Draft {
  company: string;
  title: string;
  location: string;
  experience: string;
  url: string;
  description: string;
}

const EMPTY_DRAFT: Draft = { company: '', title: '', location: '', experience: '', url: '', description: '' };

function sourceLabel(source: string): string {
  if (source === 'wanted') return '원티드';
  if (source === 'manual') return '직접 추가';
  return source;
}

function parseYears(raw: string): number | undefined {
  const t = raw.trim();
  if (!t) return undefined;
  if (!/^-?\d+$/.test(t)) throw new Error('경력 연차는 비우거나 0~30 사이 정수로 적어 주세요.');
  const n = Number(t);
  if (n < -1 || n > 30) throw new Error('경력 연차는 비우거나 0~30 사이 정수로 적어 주세요.');
  return n;
}

export function JobsView({ selectedId, onResume }: JobsViewProps) {
  const dialogs = useDialogs();
  const [keyword, setKeyword] = useState('');
  const [maxPages, setMaxPages] = useState(1);
  const [years, setYears] = useState('');
  const [filter, setFilter] = useState<JobListFilter>('all');
  const [sort, setSort] = useState<'recent' | 'fit'>('recent');
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [jobs, setJobs] = useState<JobPosting[] | null>(null);
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [desc, setDesc] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'collect' | 'add' | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [importMode, setImportMode] = useState<'source' | 'review'>('source');
  const [importText, setImportText] = useState('');
  const [capture, setCapture] = useState<File | null>(null);
  const captureInput = useRef<HTMLInputElement>(null);
  const [importWarning, setImportWarning] = useState('');
  const importRequest = useRef<AbortController | null>(null);
  const [resumeError, setResumeError] = useState<{ jobId: string; message: string; fromCareer: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [listTick, setListTick] = useState(0);
  const [detailTick, setDetailTick] = useState(0);
  const detailRef = useRef<HTMLDivElement>(null);
  const modalRef = useRef<HTMLDialogElement>(null);

  // 주소에 공고 id가 있으면 상세 모달을 연다.
  useEffect(() => {
    const d = modalRef.current;
    if (!d) return;
    if (selectedId && !d.open) withHk((hk) => hk.openDialog(d));
    if (!selectedId && d.open) d.close();
  }, [selectedId]);

  useEffect(() => {
    const t = setTimeout(() => setQ(qInput), 250);
    return () => clearTimeout(t);
  }, [qInput]);

  useEffect(() => {
    let cancel = false;
    jobsApi
      .list(filter, q, sort)
      .then((rows) => !cancel && setJobs(rows))
      .catch((err) => !cancel && setError(errorMessage(err)));
    return () => {
      cancel = true;
    };
  }, [filter, q, sort, listTick]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let cancel = false;
    jobsApi
      .get(selectedId)
      .then((row) => {
        if (cancel) return;
        setDetail(row);
        setDesc(row.description);
      })
      .catch((err) => {
        if (cancel) return;
        setError(errorMessage(err));
        go('jobs', null, { replace: true });
      });
    return () => {
      cancel = true;
    };
  }, [selectedId, detailTick]);

  const showing = detail && detail.id === selectedId ? detail : null;
  const descDirty = !!showing && desc !== showing.description;

  // 상세의 「더 보기」 메뉴는 공고를 고를 때마다 새로 생긴다.
  useEffect(() => {
    if (showing && detailRef.current) {
      const el = detailRef.current;
      withHk((hk) => hk.initMenus(el));
    }
  }, [showing?.id]);

  async function run(name: string, work: () => Promise<void>, onError: (m: string) => void = setError) {
    setBusy(name);
    setError(null);
    try {
      await work();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  function openJobResume(jobId: string, careerDrafts?: CareerResumeSelection[]) {
    setResumeError(null);
    void run(
      'resume',
      async () => {
        const { resumeId } = await jobsApi.openResume(
          jobId,
          careerDrafts?.map((item) => item.id),
          careerDrafts,
        );
        onResume(resumeId);
      },
      (message) => setResumeError({ jobId, message, fromCareer: !!careerDrafts?.length }),
    );
  }

  function openDialog(kind: 'collect' | 'add') {
    setDialogError(null);
    if (kind === 'add') {
      setImportMode('source');
      setImportText('');
      setCapture(null);
      setImportWarning('');
      setDraft(EMPTY_DRAFT);
    }
    setDialog(kind);
  }

  function closeImport() {
    const running = importRequest.current;
    importRequest.current = null;
    if (running) {
      running.abort();
      setBusy(null);
    }
    setDialog(null);
  }

  async function onImport(e: FormEvent) {
    e.preventDefault();
    const input = importText.trim();
    if (!input && !capture) {
      setDialogError('공고 링크, 캡처 또는 텍스트를 넣어 주세요.');
      return;
    }
    const controller = new AbortController();
    importRequest.current = controller;
    setBusy('import');
    setDialogError(null);
    try {
      const image = capture ? await encodeJobCapture(capture) : undefined;
      const isLink = /^https?:\/\/[^\s]+$/i.test(input);
      const { warning, ...draft } = await jobsApi.importJob({ url: isLink ? input : undefined, text: isLink ? undefined : input, image }, controller.signal);
      if (!controller.signal.aborted) {
        setDraft(draft);
        setImportWarning(warning);
        setImportMode('review');
      }
    } catch (err) {
      if (!controller.signal.aborted) setDialogError(errorMessage(err));
    } finally {
      if (importRequest.current === controller) {
        importRequest.current = null;
        setBusy(null);
      }
    }
  }

  function onCollect(e: FormEvent) {
    e.preventDefault();
    const kw = keyword.trim();
    if (!kw) {
      setDialogError('검색어를 입력해 주세요.');
      return;
    }
    void run(
      'collect',
      async () => {
        const y = parseYears(years);
        const result = await jobsApi.collect(kw, maxPages, y);
        setDialog(null);
        const extra = result.errors.length ? ` ${result.errors.join(' ')}` : '';
        toast(`${result.added}건을 추가하고 ${result.skipped}건은 건너뛰었습니다.${extra}`);
        setListTick((n) => n + 1);
      },
      setDialogError,
    );
  }

  function onCreate(e: FormEvent) {
    e.preventDefault();
    const company = draft.company.trim();
    const title = draft.title.trim();
    const description = draft.description.trim();
    if (!company || !title || !description) {
      setDialogError('회사명, 공고명, 본문을 입력해 주세요.');
      return;
    }
    const url = draft.url.trim();
    if (url && !/^https?:\/\//i.test(url)) {
      setDialogError('원문 주소는 http:// 또는 https://로 시작해야 합니다.');
      return;
    }
    void run(
      'add',
      async () => {
        const job = await jobsApi.create({
          company,
          title,
          description,
          location: draft.location.trim() || undefined,
          experience: draft.experience.trim() || undefined,
          url: url || undefined,
        });
        setDraft(EMPTY_DRAFT);
        setDialog(null);
        go('jobs', job.id);
        toast('공고를 추가했습니다.');
        setListTick((n) => n + 1);
      },
      setDialogError,
    );
  }

  function onRescore() {
    void run('rescore', async () => {
      const result = await jobsApi.rescore();
      toast(`이력서 기준으로 ${result.rescored}건의 적합도를 다시 계산했습니다.`);
      setListTick((n) => n + 1);
      setDetailTick((n) => n + 1);
    });
  }

  function setStatus(status: JobPosting['status']) {
    if (!showing) return;
    void run('status', async () => {
      const updated = await jobsApi.patch(showing.id, { status });
      setDetail({ ...showing, ...updated });
      setListTick((n) => n + 1);
    });
  }

  function saveDescription() {
    if (!showing) return;
    void run('desc', async () => {
      await jobsApi.patch(showing.id, { description: desc });
      const full = await jobsApi.get(showing.id);
      setDetail(full);
      setDesc(full.description);
      setListTick((n) => n + 1);
      toast('본문을 저장하고 적합도를 다시 계산했습니다.');
    });
  }

  function addToTracker() {
    if (!showing || showing.application) return;
    void run('apply', async () => {
      await jobsApi.addApplication({ jobId: showing.id });
      const full = await jobsApi.get(showing.id);
      setDetail(full);
      setDesc(full.description);
      setListTick((n) => n + 1);
      toast('지원 현황에 넣었습니다.');
    });
  }

  async function removeJob() {
    if (!showing) return;
    const ok = await dialogs.confirm({
      title: '공고를 삭제할까요?',
      body: `「${showing.company}」 ${showing.title} 공고를 삭제합니다. 삭제한 뒤에는 되돌릴 수 없습니다.`,
      action: '삭제',
      danger: true,
    });
    if (!ok) return;
    void run('delete', async () => {
      await jobsApi.remove(showing.id);
      setDetail(null);
      go('jobs', null, { replace: true });
      setListTick((n) => n + 1);
      toast('공고를 삭제했습니다.');
    });
  }

  function setField<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  const closeModal = () => go('jobs', null, { replace: false });

  return (
    <main id="main" className="dym-page">
      <div className="dym-head">
        <div>
          <h1>공고</h1>
        </div>
        <div className="hk-cluster">
          <button className="hk-btn" type="button" onClick={onRescore} aria-busy={busy === 'rescore' || undefined}>
            <Icon name="refresh" small />
            다시 채점
          </button>
          <button className="hk-btn hk-btn--primary" type="button" onClick={() => openDialog('add')}>
            <Icon name="plus" small />
            공고 추가
          </button>
          <button className="hk-btn" type="button" onClick={() => openDialog('collect')}>
            <Icon name="download" small />
            원티드에서 가져오기
          </button>
        </div>
      </div>

      {error && <ErrorBanner message={error} onClose={() => setError(null)} />}

      <div className="dym-toolbar">
        <label className="hk-visually-hidden" htmlFor="job-search">
          검색
        </label>
        <input className="hk-input" id="job-search" type="search" value={qInput} placeholder="검색" onChange={(e) => setQInput(e.target.value)} />
        <div className="hk-chips" role="group" aria-label="상태로 거르기">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" className="hk-chip" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
              {f.label}
            </button>
          ))}
        </div>
        <div className="hk-chips" role="group" aria-label="정렬">
          <button type="button" className="hk-chip" aria-pressed={sort === 'recent'} onClick={() => setSort('recent')}>
            최신순
          </button>
          <button type="button" className="hk-chip" aria-pressed={sort === 'fit'} onClick={() => setSort('fit')}>
            적합도순
          </button>
        </div>
        {jobs && <span className="hk-text-ui hk-text-muted">{jobs.length.toLocaleString('ko-KR')}건</span>}
      </div>

      {jobs === null ? (
        <div className="hk-stack hk-gap-2" aria-hidden="true">
          <span className="hk-skeleton dym-w-70" />
          <span className="hk-skeleton dym-w-90" />
        </div>
      ) : jobs.length === 0 ? (
        <div className="hk-empty hk-panel">
          <Icon name="briefcase" />
          <h2 className="hk-empty__title">{q || filter !== 'all' ? '조건에 맞는 공고가 없습니다' : '아직 공고가 없습니다'}</h2>
          <p className="hk-empty__desc">
            {q || filter !== 'all' ? '다른 검색어를 쓰거나 「전체」를 눌러 보세요.' : '원티드에서 가져오거나 공고 본문을 직접 붙여 넣으면 여기에 나옵니다.'}
          </p>
          {(q || filter !== 'all') && (
            <div className="hk-empty__actions">
              <button
                className="hk-btn"
                type="button"
                onClick={() => {
                  setQInput('');
                  setFilter('all');
                }}
              >
                필터 해제
              </button>
            </div>
          )}
        </div>
      ) : (
        <ul className="dym-grid" aria-label="공고 목록">
          {jobs.map((job) => (
            <li key={job.id}>
              <a className="dym-card" href={href('jobs', job.id)} aria-current={job.id === selectedId ? 'true' : undefined}>
                <div className="dym-card__art">
                  <span className="dym-card__mark" aria-hidden="true">
                    龍
                  </span>
                  <span className="dym-card__brand">{job.company}</span>
                  <span className="dym-card__sub">{job.title}</span>
                </div>
                <div className="dym-card__info">
                  <span className="dym-card__meta">
                    <Match score={job.fitScore} />
                    <span className="dym-tag">{STATUS_LABEL[job.status]}</span>
                  </span>
                  <span className="dym-card__meta">{[job.location, job.experience].filter(Boolean).join(' · ')}</span>
                </div>
              </a>
            </li>
          ))}
        </ul>
      )}

      <dialog className="dym-modal" ref={modalRef} aria-labelledby="job-title" onClose={closeModal}>
        {selectedId && !showing && (
          <div className="dym-modal__body">
            <p className="hk-msg__status">
              <span className="hk-spinner" aria-hidden="true" />
              공고를 불러오고 있습니다
            </p>
          </div>
        )}
        {showing && (
          <div ref={detailRef}>
            <div className="dym-modal__hero">
              <button className="dym-round dym-modal__close" type="button" aria-label="공고 닫기" onClick={() => modalRef.current?.close()}>
                <Icon name="x" />
              </button>
              <p className="dym-hero__kicker">{sourceLabel(showing.source)}</p>
              <h2 id="job-title">{showing.company}</h2>
              <p className="dym-hero__desc">{showing.title}</p>
              {resumeError?.jobId === showing.id && !resumeError.fromCareer && (
                <ErrorBanner message={resumeError.message} onClose={() => setResumeError(null)} />
              )}
              <div className="dym-hero__actions">
                <button type="button" className="dym-play" disabled={busy !== null} onClick={() => openJobResume(showing.id)}>
                  <Icon name="play" />
                  {busy === 'resume' ? '이력서 여는 중…' : showing.tailoredResumeId ? '이 공고용 이력서 열기' : '이 공고용 이력서 만들기'}
                </button>
                <button
                  type="button"
                  className="dym-round"
                  aria-pressed={showing.status === 'saved'}
                  aria-label={showing.status === 'saved' ? '저장 해제' : '저장'}
                  data-hk-tooltip=""
                  disabled={busy === 'status'}
                  onClick={() => setStatus(showing.status === 'saved' ? 'new' : 'saved')}
                >
                  <Icon name={showing.status === 'saved' ? 'check' : 'plus'} />
                </button>
                <button className="dym-ghost" type="button" disabled={!!showing.application || busy === 'apply'} onClick={addToTracker}>
                  {showing.application ? '지원 현황에 있음' : '지원 현황에 추가'}
                </button>
                <button
                  className="dym-round"
                  type="button"
                  popoverTarget={`job-menu-${showing.id}`}
                  aria-haspopup="menu"
                  aria-expanded="false"
                  aria-label={`${showing.company} 공고 더 보기`}
                >
                  <Icon name="more" />
                </button>
                <div className="hk-menu" id={`job-menu-${showing.id}`} popover="auto" role="menu" aria-label={`${showing.company} 공고 작업`}>
                  <button className="hk-menu__item" type="button" role="menuitem" onClick={() => setStatus(showing.status === 'hidden' ? 'new' : 'hidden')}>
                    {showing.status === 'hidden' ? '숨김 해제' : '목록에서 숨기기'}
                  </button>
                  <button className="hk-menu__item hk-menu__item--danger" type="button" role="menuitem" onClick={() => void removeJob()}>
                    <Icon name="trash" small />
                    공고 삭제
                  </button>
                </div>
              </div>
            </div>
            <div className="dym-modal__body">
              <JobDocuments
                key={showing.id}
                jobId={showing.id}
                documents={showing.documents}
                tailoredResumeId={showing.tailoredResumeId}
                onOpen={onResume}
                onChange={(next) => setDetail((current) => (current?.id === showing.id ? { ...current, ...next } : current))}
              />
              <div className="hk-stack">
                <p className="dym-hero__meta">
                  <Match score={showing.fit?.score ?? showing.fitScore} />
                  {showing.experience && <span className="dym-tag">{showing.experience}</span>}
                  {showing.location && <span>{showing.location}</span>}
                  <span>{STATUS_LABEL[showing.status]}</span>
                </p>
                <div className="hk-field">
                  <label className="hk-label" htmlFor="job-desc">
                    공고 본문
                  </label>
                  <textarea className="hk-textarea dym-tall" id="job-desc" value={desc} maxLength={50000} onChange={(e) => setDesc(e.target.value)} />
                </div>
                <div className="hk-cluster">
                  <button type="button" className="hk-btn" disabled={!descDirty} aria-busy={busy === 'desc' || undefined} onClick={saveDescription}>
                    본문 저장
                  </button>
                  {showing.url && (
                    <a className="hk-btn" href={showing.url} target="_blank" rel="noreferrer">
                      <Icon name="external" small /> 공고 원문 보기
                    </a>
                  )}
                </div>
              </div>
              <div className="hk-stack">
                {!showing.fit ? (
                  <p className="hk-text-ui hk-text-muted">비교할 이력서가 없어 적합도를 계산하지 않았습니다.</p>
                ) : (
                  <>
                    <p className="hk-text-ui hk-text-muted">
                      {showing.fit.requiredYears !== null && `요구 경력 ${showing.fit.requiredYears}년 · `}
                      {showing.fit.resumeYears !== null && `내 경력 약 ${showing.fit.resumeYears}년`}
                    </p>
                    <div className="hk-stack hk-gap-2">
                      <h3 className="hk-label">맞는 키워드</h3>
                      <div className="hk-cluster">
                        {showing.fit.matched.length === 0 && <span className="hk-text-ui hk-text-muted">없습니다.</span>}
                        {showing.fit.matched.map((name) => (
                          <span key={name} className="hk-badge hk-badge--success">
                            {name}
                          </span>
                        ))}
                      </div>
                    </div>
                    {showing.fit.missing.length > 0 && (
                      <div className="hk-stack hk-gap-2">
                        <h3 className="hk-label">이력서에 없는 키워드</h3>
                        <div className="hk-cluster">
                          {showing.fit.missing.map((name) => (
                            <span key={name} className="hk-badge hk-badge--warning">
                              {name}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    {showing.fit.notes.length > 0 && (
                      <ul className="dym-bullets hk-text-ui hk-text-warning">
                        {showing.fit.notes.map((note) => (
                          <li key={note}>{note}</li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
                <CareerRecommendations
                  key={`${showing.id}:${showing.updatedAt}`}
                  jobId={showing.id}
                  busy={busy !== null}
                  applyError={resumeError?.jobId === showing.id && resumeError.fromCareer ? resumeError.message : null}
                  onDismissApplyError={() => setResumeError(null)}
                  onApply={(ids) => openJobResume(showing.id, ids)}
                />
              </div>
            </div>
          </div>
        )}
      </dialog>

      <FormDialog
        open={dialog === 'collect'}
        title="원티드에서 가져오기"
        submitLabel="공고 가져오기"
        busy={busy === 'collect'}
        error={dialogError}
        onClose={() => setDialog(null)}
        onSubmit={onCollect}
      >
        <div className="hk-field">
          <label className="hk-label" htmlFor="collect-keyword">
            검색어
          </label>
          <input
            className="hk-input"
            id="collect-keyword"
            value={keyword}
            maxLength={50}
            placeholder="예: 백엔드"
            autoFocus
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
        <div className="dym-two">
          <div className="hk-field">
            <label className="hk-label" htmlFor="collect-pages">
              가져올 페이지 수
            </label>
            <div className="hk-select">
              <select id="collect-pages" value={maxPages} onChange={(e) => setMaxPages(Number(e.target.value))}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n}쪽
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="hk-field">
            <label className="hk-label" htmlFor="collect-years">
              경력 연차 <span className="hk-label__optional">(선택)</span>
            </label>
            <input
              className="hk-input"
              id="collect-years"
              value={years}
              inputMode="numeric"
              placeholder="비우면 전체"
              onChange={(e) => setYears(e.target.value)}
            />
          </div>
        </div>
      </FormDialog>

      <FormDialog
        open={dialog === 'add'}
        title={importMode === 'source' ? '공고 추가' : '공고 내용 확인'}
        submitLabel={importMode === 'source' ? (busy === 'import' ? '정리 중…' : 'Kiro로 정리') : '공고 저장'}
        busy={busy === 'add' || busy === 'import'}
        error={dialogError}
        onClose={closeImport}
        onSubmit={importMode === 'source' ? (e) => void onImport(e) : onCreate}
      >
        {importMode === 'source' ? (
          <div
            className="hk-stack"
            onPaste={(e) => {
              const file = Array.from(e.clipboardData.files).find((f) => f.type.startsWith('image/'));
              if (file) {
                e.preventDefault();
                setCapture(file);
              }
            }}
          >
            <div className="hk-field">
              <label className="hk-label" htmlFor="job-source">
                공고 링크 또는 본문
              </label>
              <textarea
                className="hk-textarea"
                id="job-source"
                rows={5}
                maxLength={40000}
                placeholder="공고 링크를 붙여 넣거나, 본문을 적어 주세요."
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
              />
            </div>
            <div className="hk-field">
              <div className="hk-cluster">
                <button className="hk-btn" type="button" onClick={() => captureInput.current?.click()}>
                  <Icon name="upload" small />
                  캡처 파일 선택
                </button>
              </div>
              <input
                ref={captureInput}
                hidden
                aria-label="공고 캡처 파일"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) setCapture(file);
                  e.target.value = '';
                }}
              />
              <p className="hk-help">위 입력칸에 캡처를 붙여 넣을 수도 있습니다.</p>
              {capture && (
                <div className="hk-cluster">
                  <span className="hk-text-ui">{capture.name}</span>
                  <button className="hk-btn hk-btn--sm hk-btn--ghost" type="button" onClick={() => setCapture(null)}>
                    캡처 제거
                  </button>
                </div>
              )}
            </div>
            <div>
              <button
                className="hk-btn hk-btn--ghost"
                type="button"
                disabled={busy === 'import'}
                onClick={() => {
                  setDialogError(null);
                  setDraft({
                    ...EMPTY_DRAFT,
                    description: /^https?:\/\/[^\s]+$/i.test(importText.trim()) ? '' : importText.trim(),
                    url: /^https?:\/\/[^\s]+$/i.test(importText.trim()) ? importText.trim() : '',
                  });
                  setImportMode('review');
                }}
              >
                직접 입력
              </button>
            </div>
          </div>
        ) : (
          <>
            {importWarning && <p className="hk-text-ui hk-text-warning">{importWarning}</p>}
            <div>
              <button
                className="hk-btn hk-btn--ghost"
                type="button"
                disabled={busy === 'add'}
                onClick={() => {
                  setDialogError(null);
                  setImportWarning('');
                  setImportMode('source');
                }}
              >
                입력으로 돌아가기
              </button>
            </div>
            <div className="hk-field">
              <label className="hk-label" htmlFor="add-company">
                회사명
              </label>
              <input
                className="hk-input"
                id="add-company"
                required
                maxLength={200}
                value={draft.company}
                autoFocus
                onChange={(e) => setField('company', e.target.value)}
              />
            </div>
            <div className="hk-field">
              <label className="hk-label" htmlFor="add-title">
                공고명
              </label>
              <input className="hk-input" id="add-title" required maxLength={300} value={draft.title} onChange={(e) => setField('title', e.target.value)} />
            </div>
            <div className="dym-two">
              <div className="hk-field">
                <label className="hk-label" htmlFor="add-location">
                  근무지 <span className="hk-label__optional">(선택)</span>
                </label>
                <input className="hk-input" id="add-location" maxLength={200} value={draft.location} onChange={(e) => setField('location', e.target.value)} />
              </div>
              <div className="hk-field">
                <label className="hk-label" htmlFor="add-exp">
                  경력 <span className="hk-label__optional">(선택)</span>
                </label>
                <input
                  className="hk-input"
                  id="add-exp"
                  maxLength={200}
                  placeholder="예: 경력 3~7년"
                  value={draft.experience}
                  onChange={(e) => setField('experience', e.target.value)}
                />
              </div>
            </div>
            <div className="hk-field">
              <label className="hk-label" htmlFor="add-url">
                원문 주소 <span className="hk-label__optional">(선택)</span>
              </label>
              <input
                className="hk-input"
                id="add-url"
                type="url"
                maxLength={2000}
                placeholder="https://"
                value={draft.url}
                onChange={(e) => setField('url', e.target.value)}
              />
            </div>
            <div className="hk-field">
              <label className="hk-label" htmlFor="add-desc">
                본문
              </label>
              <textarea
                className="hk-textarea"
                id="add-desc"
                required
                maxLength={50000}
                value={draft.description}
                onChange={(e) => setField('description', e.target.value)}
              />
            </div>
          </>
        )}
      </FormDialog>
    </main>
  );
}
