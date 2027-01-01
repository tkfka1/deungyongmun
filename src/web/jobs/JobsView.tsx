import { agentMode } from '../agentMode';
import { AgentRequest } from '../AgentRequest';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CareerResumeSelection } from '../../shared/career.js';
import type { JobPosting } from '../../shared/job.js';
import { useDialogs } from '../ui/dialogs';
import { FormDialog } from '../ui/FormDialog';
import { Icon } from '../ui/Icon';
import { toast, withHk } from '../ui/hk';
import { Home, JobMenu, JobFeature, FitLabel, useInsights, APPLY_HINT, AnalysisRecord } from '../Home';
import type { ProviderView } from '../aiApi';
import { JobCoverArt } from './JobCoverArt';
import { JobReviewPanel } from './JobReviewPanel';
import { findJobsTask } from './muse';
import { JobResume } from './JobResume';
import type { DraftPreview } from '../../shared/preparation';
import { ErrorBanner } from '../ui/parts';
import { go, href, type LeaveGuard } from '../ui/route';
import { errorMessage, JobsApiError, jobsApi, type JobDetail, type JobListFilter, type JobListItem } from './api';
import { CareerRecommendations } from './CareerRecommendations';
import { encodeJobCapture } from './jobCapture';
import { CoverPicker, JobCoverEditor, useCoverDraft } from './JobCoverEditor';
import { JobRequirements } from './JobRequirements';
import { request } from '../api';
import { JobDocuments } from './JobDocuments';
import { jobDraft, JobFields, type JobDraft } from './JobFields';
import './detail.css';

export interface JobsViewProps {
  profileId: string;
  museStart: boolean;
  beforeLeave: LeaveGuard;
  providers: ProviderView[];
  /** 주소(#/jobs/<id>)로 고른 공고 */
  selectedId: string | null;
  onResume: (resumeId: string, jobId: string) => void;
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

function sourceLabel(source: string): string {
  if (source === 'wanted') return '원티드';
  if (source === 'manual') return '';
  return source;
}

function splitJobInput(input: string): { url: string; text: string } {
  const lines = input.trim().split(/\r?\n/);
  const first = lines[0]?.trim() ?? '';
  return /^https?:\/\/[^\s]+$/i.test(first) ? { url: first, text: lines.slice(1).join('\n').trim() } : { url: '', text: input.trim() };
}

function parseYears(raw: string): number | undefined {
  const t = raw.trim();
  if (!t) return undefined;
  if (!/^-?\d+$/.test(t)) throw new Error('경력 연차는 비우거나 0~30 사이 정수로 적어 주세요.');
  const n = Number(t);
  if (n < -1 || n > 30) throw new Error('경력 연차는 비우거나 0~30 사이 정수로 적어 주세요.');
  return n;
}

export function JobsView({ profileId, museStart, selectedId, onResume, beforeLeave, providers }: JobsViewProps) {
  const dialogs = useDialogs();
  const [asking, setAsking] = useState(false);
  const [draftDirty, setDraftDirty] = useState(false);
  useEffect(() => {
    if (!draftDirty) return;
    beforeLeave.current = () =>
      dialogs.confirm({
        title: '저장하지 않은 서류 내용이 있습니다.',
        body: '이어서 작성하려면 취소한 뒤 초안을 임시 저장하세요.',
        action: '저장하지 않고 나가기',
        danger: true,
      });
    return () => {
      beforeLeave.current = null;
    };
  }, [draftDirty, beforeLeave, dialogs]);

  const [inProgress, setInProgress] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void request<string[]>('/api/preparation/checkpoints')
      .then((ids) => {
        if (live) setInProgress(ids);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const [keyword, setKeyword] = useState('');
  const [maxPages, setMaxPages] = useState(1);
  const [years, setYears] = useState('');
  const [filter, setFilter] = useState<JobListFilter>('all');
  const [sort, setSort] = useState<'recent' | 'fit'>('recent');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);
  function closeSearch() {
    setSearchOpen(false);
    setQInput('');
    setQ('');
    requestAnimationFrame(() => searchButton.current?.focus());
  }
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [jobs, setJobs] = useState<JobListItem[] | null>(null);
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [editDraft, setEditDraft] = useState<JobDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'collect' | 'add' | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [existingJobId, setExistingJobId] = useState<string>();
  const [draft, setDraft] = useState(jobDraft);
  const draftCover = useCoverDraft();
  const [importMode, setImportMode] = useState<'source' | 'review'>(agentMode ? 'review' : 'source');
  const [importText, setImportText] = useState('');
  const [capture, setCapture] = useState<File | null>(null);
  const captureInput = useRef<HTMLInputElement>(null);
  const [importWarning, setImportWarning] = useState('');
  const importRequest = useRef<AbortController | null>(null);
  const [resumeError, setResumeError] = useState<{ jobId: string; message: string; fromCareer: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [listTick, setListTick] = useState(0);
  const insights = useInsights(profileId, listTick);
  const [autoResume, setAutoResume] = useState(true);
  const emptyStart = museStart && jobs?.length === 0 && !q && filter === 'all';

  // Muse에서 첫 공고를 등록한 다음 탭으로 돌아오면 목록과 비교 결과를 함께 읽는다.
  useEffect(() => {
    if (!emptyStart) return;
    const refresh = () => setListTick((tick) => tick + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [emptyStart]);
  const filesRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const modalRef = useRef<HTMLDialogElement>(null);
  const importInput = useRef<HTMLTextAreaElement>(null);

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

  // biome-ignore lint/correctness/useExhaustiveDependencies: 공고가 바뀌면 같은 조건으로 목록을 다시 읽는다.
  useEffect(() => {
    let cancel = false;
    jobsApi
      .list(profileId, filter, q, sort)
      .then((rows) => !cancel && setJobs(rows))
      .catch((err) => !cancel && setError(errorMessage(err)));
    return () => {
      cancel = true;
    };
  }, [profileId, filter, q, sort, listTick]);

  useEffect(() => {
    setAsking(false);
    setEditDraft(null);
    setDetailError(null);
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
      })
      .catch((err) => {
        if (cancel) return;
        setError(errorMessage(err));
        go('jobs', null, { replace: true });
      });
    return () => {
      cancel = true;
    };
  }, [selectedId]);

  const showing = detail && detail.id === selectedId ? detail : null;
  const applicationId = showing?.application?.id;
  const insight = showing ? insights.data?.get(showing.id) : undefined;
  const showingId = showing?.id;
  const originalDraft = jobDraft(showing ?? undefined);
  const edits = editDraft ? Object.entries(editDraft).filter(([key, value]) => value.trim() !== originalDraft[key as keyof JobDraft]) : [];

  useEffect(() => {
    if (dialog === 'add' && importMode === 'source') importInput.current?.focus();
  }, [dialog, importMode]);

  // 상세의 「더 보기」 메뉴는 공고를 고를 때마다 새로 생긴다.
  useEffect(() => {
    if (showingId && detailRef.current) {
      const el = detailRef.current;
      withHk((hk) => hk.initMenus(el));
    }
  }, [showingId]);

  async function run(name: string, work: () => Promise<void>, onError: (message: string, cause: unknown) => void = setError) {
    setBusy(name);
    setError(null);
    try {
      await work();
    } catch (err) {
      onError(errorMessage(err), err);
    } finally {
      setBusy(null);
    }
  }

  function openJobResume(jobId: string, careerDrafts?: CareerResumeSelection[]) {
    setResumeError(null);
    void run(
      'resume',
      async () => {
        if (!(await confirmDiscard())) return;
        const { resumeId } = await jobsApi.openResume(
          jobId,
          careerDrafts?.map((item) => item.id),
          careerDrafts,
        );
        beforeLeave.current = null;
        onResume(resumeId, jobId);
      },
      (message) => setResumeError({ jobId, message, fromCareer: !!careerDrafts?.length }),
    );
  }

  function openDialog(kind: 'collect' | 'add') {
    setDialogError(null);
    setExistingJobId(undefined);
    if (kind === 'add') {
      setAutoResume(true);
      resetImport();
    }
    setDialog(kind);
  }

  function resetImport() {
    draftCover.clear();
    setImportMode(agentMode ? 'review' : 'source');
    setImportText('');
    setCapture(null);
    setImportWarning('');
    setDraft(jobDraft());
  }

  function closeImport() {
    draftCover.clear();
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
    const { url, text } = splitJobInput(importText);
    if (!url && !text && !capture) {
      setDialogError('공고 링크, 캡처 또는 텍스트를 넣어 주세요.');
      return;
    }
    const controller = new AbortController();
    importRequest.current = controller;
    setBusy('import');
    setDialogError(null);
    setExistingJobId(undefined);
    try {
      const image = capture ? await encodeJobCapture(capture) : undefined;
      const { warning, ...draft } = await jobsApi.importJob({ url: url || undefined, text: text || undefined, image }, controller.signal);
      if (!controller.signal.aborted) {
        setDraft(draft);
        if (capture) void draftCover.select(capture);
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
        const result = await jobsApi.collect(profileId, kw, maxPages, y);
        setDialog(null);
        const extra = result.errors.length ? ` ${result.errors.join(' ')}` : '';
        toast(`${result.added}건을 추가하고 ${result.skipped}건은 건너뛰었습니다.${extra}`);
        setListTick((n) => n + 1);
      },
      setDialogError,
    );
  }

  async function prepareResume(id: string) {
    const url = '/api/preparation/' + encodeURIComponent(id);
    const preview = await request<DraftPreview | { skipped: string }>(url + '/preview', {
      method: 'POST',
      body: JSON.stringify({ kinds: ['resume'], primaryOnly: true }),
    });
    if ('skipped' in preview) return preview.skipped;
    try {
      await request(url + '/save', { method: 'POST', body: JSON.stringify({ token: preview.token, primaryOnly: true }) });
      return null;
    } finally {
      void request(url + '/preview/' + preview.token, { method: 'DELETE' }).catch(() => {});
    }
  }

  async function openAttached(id: string) {
    if (showing && (await confirmDiscard())) {
      beforeLeave.current = null;
      onResume(id, showing.id);
    }
  }

  function onCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || draftCover.processing || draftCover.error) return;
    setExistingJobId(undefined);
    const addNext = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'secondary';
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
        const job = await jobsApi.create(profileId, {
          company,
          title,
          description,
          location: draft.location.trim() || undefined,
          experience: draft.experience.trim() || undefined,
          url: url || undefined,
          cover: draftCover.image,
        });
        let notice = '공고를 추가했습니다.';
        if (autoResume) {
          try {
            const skipped = await prepareResume(job.id);
            notice = skipped ? '공고를 저장했습니다. ' + skipped : '공고를 저장하고 맞춤 이력서를 만들었습니다.';
          } catch (err) {
            notice = '공고를 저장했습니다. ' + errorMessage(err);
          }
        }
        if (addNext) {
          resetImport();
        } else {
          draftCover.clear();
          setDialog(null);
          go('jobs', job.id);
        }
        toast(notice);
        setListTick((n) => n + 1);
      },
      (message, cause) => {
        setDialogError(message);
        if (cause instanceof JobsApiError) setExistingJobId(cause.existingJobId);
      },
    );
  }

  function setStatus(status: JobPosting['status']) {
    if (!showing) return;
    void run(
      'status',
      async () => {
        const updated = await jobsApi.patch(showing.id, { status });
        setDetail((current) => (current?.id === showing.id ? { ...current, ...updated, cover: updated.cover, companyCover: updated.companyCover } : current));
        setListTick((n) => n + 1);
      },
      setDetailError,
    );
  }

  function saveDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!showing || !editDraft || !edits.length || busy) return;
    setDetailError(null);
    if (!editDraft.company.trim() || !editDraft.title.trim()) {
      setDetailError('회사명과 공고명을 입력해 주세요.');
      return;
    }
    void run(
      'edit',
      async () => {
        const changes = Object.fromEntries(edits.map(([key, value]) => [key, value.trim()]));
        await jobsApi.patch(showing.id, changes);
        const full = await jobsApi.get(showing.id);
        setDetail((current) => (current?.id === showing.id ? full : current));
        setEditDraft(null);
        setListTick((n) => n + 1);
        toast('공고 내용을 저장했습니다.');
      },
      setDetailError,
    );
  }

  function addToTracker(jobId: string) {
    if (busy || (showing?.id === jobId && showing.application)) return;
    if (showing) setDetailError(null);
    void run(
      `apply:${jobId}`,
      async () => {
        let notice = '지원 공고에 추가했습니다.';
        const application = await jobsApi.addApplication({ jobId }).catch(async (err) => {
          // 다른 탭에서 이미 추가했다면 기존 지원 기록을 연다.
          if (!(err instanceof JobsApiError) || err.status !== 409) throw err;
          const existing = (await jobsApi.get(jobId)).application;
          if (!existing) throw err;
          notice = '이미 지원 공고 목록에 있습니다.';
          return existing;
        });
        setDetail((current) => (current?.id === jobId ? { ...current, application, status: current.status === 'new' ? 'saved' : current.status } : current));
        setJobs((rows) => rows?.map((row) => (row.id === jobId ? { ...row, applicationId: application.id } : row)) ?? null);
        setListTick((n) => n + 1);
        toast(notice);
      },
      showing ? setDetailError : setError,
    );
  }

  async function removeJob() {
    if (!showing) return;
    const ok = await dialogs.confirm({
      title: '공고를 삭제할까요?',
      body: `「${showing.company}」 ${showing.title} 공고와 여기에 임시 저장한 초안, 보관한 제출본을 삭제합니다. 삭제한 뒤에는 되돌릴 수 없습니다.`,
      action: '삭제',
      danger: true,
    });
    if (!ok) return;
    void run(
      'delete',
      async () => {
        await jobsApi.remove(showing.id);
        beforeLeave.current = null;
        setDetail(null);
        go('jobs', null, { replace: true });
        setListTick((n) => n + 1);
        toast('공고를 삭제했습니다.');
      },
      setDetailError,
    );
  }

  async function confirmDiscard(leaving = true) {
    if (leaving && beforeLeave.current && !(await beforeLeave.current())) return false;
    return edits.length === 0 || dialogs.confirm({ title: '수정한 공고 내용을 버릴까요?', action: '수정 내용 버리기' });
  }

  async function cancelEdit() {
    if (await confirmDiscard(false)) {
      setEditDraft(null);
      setDetailError(null);
    }
  }

  async function requestClose() {
    if (busy !== 'edit' && (await confirmDiscard())) {
      beforeLeave.current = null;
      modalRef.current?.close();
    }
  }

  const closeModal = () => {
    if (selectedId) go('jobs', null, { replace: true });
  };

  return (
    <main id="main" className="dym-page dym-jobs">
      <h1 className="hk-visually-hidden">공고</h1>
      {jobs && !q && filter === 'all' && (
        <JobFeature
          jobs={jobs}
          data={insights.data}
          providers={providers}
          applyingId={busy?.startsWith('apply:') ? busy.slice(6) : null}
          onApply={addToTracker}
        />
      )}
      {error && <ErrorBanner message={error} onClose={() => setError(null)} />}
      <div className="dym-job-controls" data-searching={searchOpen || !!qInput}>
        <div className="dym-board-heading">
          <h2 id="jobs-all-title">
            {q ? '검색 결과' : filter === 'all' ? '전체 공고' : filter === 'new' ? '새 공고' : filter === 'saved' ? '저장한 공고' : '숨긴 공고'}
          </h2>
          {jobs && <span role="status">{jobs.length.toLocaleString('ko-KR')}</span>}
        </div>
        <button
          className="hk-btn hk-btn--ghost hk-btn--icon dym-search-toggle"
          type="button"
          ref={searchButton}
          aria-label="검색 열기"
          aria-controls="job-search"
          onClick={() => setSearchOpen(true)}
        >
          <Icon name="search" />
        </button>
        <label className="dym-job-search">
          <span className="hk-visually-hidden">검색</span>
          <Icon name="search" small />
          <input
            ref={searchInput}
            className="hk-input"
            id="job-search"
            type="search"
            value={qInput}
            placeholder="회사, 직무, 키워드"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                closeSearch();
              }
            }}
            onChange={(e) => setQInput(e.target.value)}
          />
        </label>
        <button type="button" className="hk-btn hk-btn--ghost hk-btn--icon dym-search-close" aria-label="검색 닫기" onClick={closeSearch}>
          <Icon name="x" />
        </button>
        <button
          className="hk-btn hk-btn--sm hk-btn--ghost dym-filter-toggle"
          type="button"
          aria-controls="job-filters"
          aria-expanded={filtersOpen}
          data-active={filter !== 'all' || sort === 'fit'}
          onClick={() => setFiltersOpen(!filtersOpen)}
        >
          <Icon name="filters" />
          <span>필터</span>
        </button>
        <button className="hk-btn hk-btn--primary hk-btn--sm dym-add-job" type="button" onClick={() => openDialog('add')}>
          <Icon name="plus" small />
          <span>공고 추가</span>
        </button>
        <JobMenu jobs={jobs ?? []} insights={insights} providers={providers} collect={() => openDialog('collect')} refresh={() => setListTick((n) => n + 1)} />
        <div id="job-filters" className="dym-board-filter" hidden={!filtersOpen}>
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
              일치율순
            </button>
          </div>
        </div>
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
          {emptyStart && (
            <div className="hk-empty__actions">
              <AgentRequest label="Muse로 공고 찾기" task={findJobsTask} />
              <a className="hk-btn hk-btn--sm hk-btn--ghost" href={href('profile')}>
                포트폴리오 열기
              </a>
            </div>
          )}
          {(q || filter !== 'all') && (
            <div className="hk-empty__actions">
              <button
                className="hk-btn"
                type="button"
                onClick={() => {
                  setQInput('');
                  setQ('');
                  setFilter('all');
                }}
              >
                필터 해제
              </button>
            </div>
          )}
        </div>
      ) : (
        <Home
          jobs={jobs}
          insights={insights}
          providers={providers}
          inProgress={inProgress}
          selectedId={selectedId}
          byFit={sort === 'fit'}
          filtered={!!q || filter !== 'all'}
          applyingId={busy?.startsWith('apply:') ? busy.slice(6) : null}
          onApply={addToTracker}
        />
      )}

      <dialog
        className="dym-modal dym-job-detail"
        ref={modalRef}
        aria-labelledby={showing ? 'job-title' : undefined}
        aria-label={showing ? undefined : '공고 상세'}
        onClose={(event) => {
          if (event.target === event.currentTarget) closeModal();
        }}
        onCancel={(event) => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          void requestClose();
        }}
      >
        {selectedId && !showing && (
          <div className="dym-modal__body">
            <p className="hk-msg__status" role="status">
              <span className="hk-spinner" aria-hidden="true" />
              공고를 불러오고 있습니다
            </p>
            <button className="hk-btn hk-btn--icon dym-modal__close" type="button" aria-label="공고 닫기" onClick={() => void requestClose()}>
              <Icon name="x" />
            </button>
          </div>
        )}
        {showing && (
          <div ref={detailRef}>
            <div className="dym-modal__hero">
              {(showing.cover || showing.companyCover) && <JobCoverArt key={showing.id} job={showing} size="wide" />}
              <button className="hk-btn hk-btn--icon dym-modal__close" type="button" aria-label="공고 닫기" onClick={() => void requestClose()}>
                <Icon name="x" />
              </button>
              <div className="dym-detail-cover">
                <JobCoverEditor
                  profileId={profileId}
                  key={showing.id}
                  job={showing}
                  disabled={busy !== null}
                  onChange={(cover, companyCover) => {
                    setDetail((current) => (current?.id === showing.id ? { ...current, cover, companyCover } : current));
                    setListTick((n) => n + 1);
                  }}
                />
              </div>
              <h2 id="job-title">
                <span className="dym-job-detail__title">{showing.title}</span>
                <span>{showing.company}</span>
              </h2>
              <div className="hk-cluster dym-job-detail__meta">
                {insight && <FitLabel info={insight} compact />}
                {showing.status === 'hidden' && <span>{STATUS_LABEL[showing.status]}</span>}
                {insight?.deadline && <time dateTime={insight.deadline}>공고상 마감일 {insight.deadline.replaceAll('-', '.')}</time>}
                {showing.location && <span>{showing.location}</span>}
                {showing.experience && <span>{showing.experience}</span>}
                {sourceLabel(showing.source) && <span>{sourceLabel(showing.source)}</span>}
              </div>
              {resumeError?.jobId === showing.id && !resumeError.fromCareer && (
                <ErrorBanner message={resumeError.message} onClose={() => setResumeError(null)} />
              )}
              <div className="hk-cluster dym-job-detail__actions">
                {applicationId ? (
                  <a
                    className="hk-btn"
                    href={href('tracker', applicationId)}
                    onClick={async (event) => {
                      if (!edits.length || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
                      event.preventDefault();
                      if (await confirmDiscard(false)) go('tracker', applicationId);
                    }}
                  >
                    지원 공고 보기 <Icon name="chevron-right" small />
                  </a>
                ) : (
                  <button
                    className="hk-btn hk-btn--primary"
                    type="button"
                    title={APPLY_HINT}
                    aria-describedby="job-apply-hint"
                    aria-busy={busy === `apply:${showing.id}` || undefined}
                    disabled={busy !== null}
                    onClick={() => addToTracker(showing.id)}
                  >
                    <Icon name="plus" small /> 지원
                  </button>
                )}
                {agentMode && (
                  <button type="button" className="hk-btn dym-ask-muse" aria-expanded={asking} aria-controls="job-review" onClick={() => setAsking(!asking)}>
                    <Icon name="message" small /> Muse에 묻기
                  </button>
                )}
                <a
                  className="hk-btn"
                  href={href('interviews', 'new', showing.id, applicationId ?? undefined)}
                  onClick={async (event) => {
                    if (!edits.length || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
                    event.preventDefault();
                    const destination = event.currentTarget.href;
                    if (await confirmDiscard(false)) window.location.href = destination;
                  }}
                >
                  모의면접
                </a>
                <button
                  type="button"
                  className="hk-btn dym-save-job"
                  aria-pressed={showing.status === 'saved'}
                  aria-label={showing.status === 'saved' ? '저장 해제' : '저장'}
                  disabled={busy !== null}
                  onClick={() => setStatus(showing.status === 'saved' ? 'new' : 'saved')}
                >
                  <Icon name={showing.status === 'saved' ? 'check' : 'bookmark'} small />
                  <span>{showing.status === 'saved' ? '저장 해제' : '저장'}</span>
                </button>
                <button
                  className="hk-btn hk-btn--icon hk-btn--ghost"
                  type="button"
                  popoverTarget={`job-menu-${showing.id}`}
                  disabled={busy !== null}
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
              {!applicationId && (
                <span id="job-apply-hint" hidden>
                  {APPLY_HINT}
                </span>
              )}
            </div>
            <div className="dym-modal__body">
              {detailError && !editDraft && (
                <div className="dym-job-detail__full">
                  <ErrorBanner message={detailError} onClose={() => setDetailError(null)} />
                </div>
              )}
              {agentMode && <JobReviewPanel key={`review:${showing.id}`} job={showing} profileId={profileId} info={insight} open={asking} />}
              <JobResume
                key={showing.id}
                job={showing}
                resumeId={insight?.resumeId}
                busy={busy !== null}
                onCreate={() => openJobResume(showing.id)}
                onOpen={(id) => void openAttached(id)}
                onDocuments={() => {
                  filesRef.current?.focus({ preventScroll: true });
                  filesRef.current?.scrollIntoView({ block: 'start' });
                }}
              />
              <div className="dym-job-detail__full dym-job-files" tabIndex={-1} ref={filesRef}>
                <JobDocuments
                  onDirty={setDraftDirty}
                  onDraftChange={(hasDraft) => setInProgress((ids) => (hasDraft ? [...new Set([...ids, showing.id])] : ids.filter((id) => id !== showing.id)))}
                  position={showing.title}
                  key={showing.id}
                  jobId={showing.id}
                  documents={showing.documents}
                  tailoredResumeId={showing.tailoredResumeId}
                  onOpen={openAttached}
                  onChange={(next) => {
                    setDetail((current) => (current?.id === showing.id ? { ...current, ...next } : current));
                    setListTick((n) => n + 1);
                  }}
                />
              </div>
              {insight && insight.score !== null && (
                <div className="dym-job-detail__full dym-insight-note">
                  <details className="dym-insight-criteria">
                    <summary>
                      일치 {insight.matched.length}개 · 확인 필요 {insight.missing.length}개
                    </summary>
                    {!!insight.matched.length && (
                      <p>
                        <strong>일치</strong> {insight.matched.join(' · ')}
                      </p>
                    )}
                    {!!insight.missing.length && (
                      <p>
                        <strong>확인 필요</strong> {insight.missing.join(' · ')}
                      </p>
                    )}
                    {insight.source !== 'local' && (
                      <p>
                        <AnalysisRecord info={insight} providers={providers} />
                      </p>
                    )}
                  </details>
                </div>
              )}
              <JobRequirements key={`${showing.id}:${showing.updatedAt}:${showing.fit?.resumeId}`} jobId={showing.id} />
              <section className="hk-stack" aria-labelledby="job-description-title">
                <div className="hk-cluster dym-job-section-header">
                  <h3 id="job-description-title">공고 본문</h3>
                  {showing.url && (
                    <a className="hk-btn hk-btn--ghost hk-btn--sm" href={showing.url} target="_blank" rel="noreferrer">
                      <Icon name="external" small /> 공고 원문 보기
                    </a>
                  )}
                  {!editDraft && (
                    <button
                      type="button"
                      className="hk-btn hk-btn--ghost hk-btn--sm"
                      onClick={() => {
                        setEditDraft(originalDraft);
                        setDetailError(null);
                      }}
                    >
                      공고 내용 수정
                    </button>
                  )}
                </div>
                {editDraft ? (
                  <form className="hk-stack" onSubmit={saveDetails}>
                    {detailError && <ErrorBanner message={detailError} onClose={() => setDetailError(null)} />}
                    <JobFields mode="edit" value={editDraft} onChange={(key, value) => setEditDraft((draft) => draft && { ...draft, [key]: value })} />
                    <div className="hk-cluster">
                      <button
                        type="submit"
                        className="hk-btn hk-btn--primary"
                        disabled={!edits.length || busy !== null}
                        aria-busy={busy === 'edit' || undefined}
                      >
                        변경 사항 저장
                      </button>
                      <button type="button" className="hk-btn hk-btn--ghost" disabled={busy === 'edit'} onClick={() => void cancelEdit()}>
                        수정 취소
                      </button>
                    </div>
                  </form>
                ) : (
                  <p className="dym-job-detail__description">{showing.description || '저장한 공고 본문이 없습니다.'}</p>
                )}
              </section>
              <section className="hk-stack" aria-labelledby="job-fit-title">
                <div className={showing.fit ? 'dym-job-section-header' : 'hk-visually-hidden'}>
                  <h3 id="job-fit-title">이력서 키워드 비교</h3>
                </div>
                {showing.fit && (
                  <>
                    {(showing.fit.requiredYears !== null || showing.fit.resumeYears !== null) && (
                      <p className="hk-text-ui hk-text-muted">
                        {[
                          showing.fit.requiredYears !== null && `요구 경력 ${showing.fit.requiredYears}년`,
                          showing.fit.resumeYears !== null && `내 경력 약 ${showing.fit.resumeYears}년`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    )}
                    <div className="hk-stack hk-gap-2">
                      <h4 className="hk-label">맞는 키워드</h4>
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
                        <h4 className="hk-label">이력서에 없는 키워드</h4>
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
              </section>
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
        title={agentMode || importMode === 'source' ? '공고 추가' : '공고 내용 확인'}
        submitLabel={importMode === 'source' ? (busy === 'import' ? '정리 중…' : 'Kiro로 정리') : '공고 저장'}
        secondarySubmitLabel={importMode === 'review' ? '저장하고 계속 추가' : undefined}
        busy={busy === 'add' || busy === 'import' || draftCover.processing || !!draftCover.error}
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
                ref={importInput}
                className="hk-textarea"
                id="job-source"
                rows={5}
                maxLength={40000}
                placeholder="링크, 본문 또는 캡처 붙여넣기"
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
                  const { url, text } = splitJobInput(importText);
                  setDraft({ ...jobDraft(), description: text, url });
                  if (capture) void draftCover.select(capture);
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
            <div className="hk-cluster">
              {existingJobId && (
                <a className="hk-btn hk-btn--sm" href={href('jobs', existingJobId)} onClick={() => setDialog(null)}>
                  등록된 공고 열기
                </a>
              )}
              {agentMode ? (
                <AgentRequest label="Muse로 공고 찾기·등록" task={findJobsTask} />
              ) : (
                <button
                  className="hk-btn hk-btn--ghost"
                  type="button"
                  disabled={busy === 'add'}
                  onClick={() => {
                    setDialogError(null);
                    setExistingJobId(undefined);
                    setImportWarning('');
                    draftCover.clear();
                    setImportMode(agentMode ? 'review' : 'source');
                  }}
                >
                  입력으로 돌아가기
                </button>
              )}
            </div>
            <label className="hk-check">
              <input type="checkbox" checked={autoResume} onChange={(e) => setAutoResume(e.target.checked)} />
              맞춤 이력서도 만들기
            </label>
            <CoverPicker draft={draftCover} disabled={busy === 'add'} />
            <JobFields mode="add" value={draft} onChange={(key, value) => setDraft((prev) => ({ ...prev, [key]: value }))} />
          </>
        )}
      </FormDialog>
    </main>
  );
}
