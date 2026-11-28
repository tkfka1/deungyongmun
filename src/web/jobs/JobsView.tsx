import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { JobPosting } from '../../shared/job.js';
import { useDialogs } from '../ui/dialogs';
import { FormDialog } from '../ui/FormDialog';
import { Icon } from '../ui/Icon';
import { toast, withHk } from '../ui/hk';
import { ErrorBanner } from '../ui/parts';
import { go, href } from '../ui/route';
import { errorMessage, jobsApi, type JobDetail, type JobListFilter } from './api';

export interface JobsViewProps {
  /** 주소(#/jobs/<id>)로 고른 공고 */
  selectedId: string | null;
  /** 「이 공고에 맞춰 이력서 고치기」 → 이력서 화면으로 이동 */
  onTailor: (jobId: string) => void;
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

function FitBadge({ score }: { score: number | null }) {
  if (score === null) return <span className="hk-badge">적합도 미계산</span>;
  const tone = score >= 70 ? 'hk-badge--success' : score >= 40 ? 'hk-badge--warning' : 'hk-badge--danger';
  return <span className={`hk-badge ${tone}`}>적합 {score}</span>;
}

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

export function JobsView({ selectedId, onTailor }: JobsViewProps) {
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
  const [busy, setBusy] = useState<string | null>(null);
  const [listTick, setListTick] = useState(0);
  const [detailTick, setDetailTick] = useState(0);
  const detailRef = useRef<HTMLDivElement>(null);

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
      .catch((err) => !cancel && setError(errorMessage(err)));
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

  function openDialog(kind: 'collect' | 'add') {
    setDialogError(null);
    setDialog(kind);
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

  return (
    <div className="hk-content hk-content--full">
      <div className="hk-page-header">
        <div className="hk-page-header__text">
          <h1>공고</h1>
          <p className="hk-page-header__desc">원티드 공고를 모으거나 직접 붙여 넣고, 내 이력서와 맞는 정도를 점수로 봅니다.</p>
        </div>
        <div className="hk-page-header__actions">
          <button className="hk-btn" type="button" onClick={onRescore} aria-busy={busy === 'rescore' || undefined}>
            <Icon name="refresh" small />
            다시 채점
          </button>
          <button className="hk-btn" type="button" onClick={() => openDialog('add')}>
            <Icon name="plus" small />
            직접 추가
          </button>
          {/* 주 버튼은 상세의 「이 공고에 맞춰 이력서 고치기」 하나만 둔다. */}
          <button className={`hk-btn${showing ? '' : ' hk-btn--primary'}`} type="button" onClick={() => openDialog('collect')}>
            <Icon name="download" small />
            원티드에서 가져오기
          </button>
        </div>
      </div>

      {error && <ErrorBanner message={error} onClose={() => setError(null)} />}

      <div className="dym-split">
        <section className="hk-panel" aria-labelledby="jobs-list-title">
          <div className="hk-panel__header">
            <h2 className="hk-panel__title" id="jobs-list-title">
              공고 목록
            </h2>
            {jobs && <span className="hk-text-ui hk-text-muted">{jobs.length.toLocaleString('ko-KR')}건</span>}
          </div>
          <div className="hk-field">
            <label className="hk-label" htmlFor="job-search">
              검색
            </label>
            <input
              className="hk-input"
              id="job-search"
              type="search"
              value={qInput}
              placeholder="회사, 공고, 지역"
              onChange={(e) => setQInput(e.target.value)}
            />
          </div>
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
          {jobs === null ? (
            <div className="hk-stack hk-gap-2" aria-hidden="true">
              <span className="hk-skeleton dym-w-70" />
              <span className="hk-skeleton dym-w-90" />
            </div>
          ) : jobs.length === 0 ? (
            <div className="hk-empty">
              <Icon name="briefcase" />
              <h3 className="hk-empty__title">{q || filter !== 'all' ? '조건에 맞는 공고가 없습니다' : '아직 공고가 없습니다'}</h3>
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
            <ul className="hk-list">
              {jobs.map((job) => (
                <li key={job.id}>
                  <a className="hk-list__item" href={href('jobs', job.id)} aria-current={job.id === selectedId ? 'true' : undefined}>
                    <div className="hk-list__main">
                      <span className="hk-list__title">{job.company}</span>
                      <span className="hk-list__meta dym-clamp">{job.title}</span>
                      <span className="hk-list__meta">{[job.location, job.experience, STATUS_LABEL[job.status]].filter(Boolean).join(' · ')}</span>
                    </div>
                    <FitBadge score={job.fitScore} />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="hk-stack" ref={detailRef}>
          {!selectedId && (
            <div className="hk-empty hk-panel">
              <Icon name="search" />
              <h2 className="hk-empty__title">공고를 골라 주세요</h2>
              <p className="hk-empty__desc">목록에서 공고를 고르면 맞는 키워드와 빠진 키워드를 보여 줍니다.</p>
            </div>
          )}
          {selectedId && !showing && (
            <section className="hk-panel" aria-label="공고 불러오는 중">
              <p className="hk-msg__status">
                <span className="hk-spinner" aria-hidden="true" />
                공고를 불러오고 있습니다
              </p>
            </section>
          )}
          {showing && (
            <>
              <section className="hk-panel" aria-labelledby="job-title">
                <div className="hk-panel__header">
                  <h2 className="hk-panel__title" id="job-title">
                    {showing.company}
                  </h2>
                  <FitBadge score={showing.fit?.score ?? showing.fitScore} />
                </div>
                <div className="hk-stack hk-gap-1">
                  <p className="dym-job-title">{showing.title}</p>
                  <p className="hk-text-ui hk-text-muted">
                    {[sourceLabel(showing.source), STATUS_LABEL[showing.status], showing.location, showing.experience].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <div className="hk-cluster">
                  <button type="button" className="hk-btn hk-btn--primary" onClick={() => onTailor(showing.id)}>
                    <Icon name="target" small />이 공고에 맞춰 이력서 고치기
                  </button>
                  <button
                    type="button"
                    className="hk-btn"
                    aria-pressed={showing.status === 'saved'}
                    disabled={busy === 'status'}
                    onClick={() => setStatus(showing.status === 'saved' ? 'new' : 'saved')}
                  >
                    {showing.status === 'saved' ? '저장됨' : '저장'}
                  </button>
                  <button type="button" className="hk-btn" disabled={!!showing.application || busy === 'apply'} onClick={addToTracker}>
                    {showing.application ? '지원 현황에 있음' : '지원 현황에 추가'}
                  </button>
                  <button
                    className="hk-btn hk-btn--icon"
                    type="button"
                    popoverTarget={`job-menu-${showing.id}`}
                    aria-haspopup="menu"
                    aria-expanded="false"
                    aria-label={`${showing.company} 공고 더 보기`}
                  >
                    <Icon name="more" />
                  </button>
                  <div className="hk-menu" id={`job-menu-${showing.id}`} popover="auto" role="menu" aria-label={`${showing.company} 공고 작업`}>
                    {showing.url && (
                      <button
                        className="hk-menu__item"
                        type="button"
                        role="menuitem"
                        onClick={() => window.open(showing.url!, '_blank', 'noopener,noreferrer')}
                      >
                        <Icon name="external" small />
                        원문 보기
                      </button>
                    )}
                    <button className="hk-menu__item" type="button" role="menuitem" onClick={() => setStatus(showing.status === 'hidden' ? 'new' : 'hidden')}>
                      {showing.status === 'hidden' ? '숨김 해제' : '목록에서 숨기기'}
                    </button>
                    <button className="hk-menu__item hk-menu__item--danger" type="button" role="menuitem" onClick={() => void removeJob()}>
                      <Icon name="trash" small />
                      공고 삭제
                    </button>
                  </div>
                </div>
              </section>

              <section className="hk-panel" aria-labelledby="fit-title">
                <div className="hk-panel__header">
                  <h2 className="hk-panel__title" id="fit-title">
                    키워드
                  </h2>
                </div>
                {!showing.fit ? (
                  <p className="hk-text-ui hk-text-muted">비교할 이력서가 없어 적합도를 계산하지 않았습니다.</p>
                ) : (
                  <>
                    <p className="hk-text-ui hk-text-muted">
                      맞는 키워드 {showing.fit.matched.length}개 · 빠진 키워드 {showing.fit.missing.length}개
                      {showing.fit.requiredYears !== null && ` · 요구 경력 ${showing.fit.requiredYears}년`}
                      {showing.fit.resumeYears !== null && ` · 내 경력 약 ${showing.fit.resumeYears}년`}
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
              </section>

              <section className="hk-panel" aria-labelledby="desc-title">
                <div className="hk-panel__header">
                  <h2 className="hk-panel__title" id="desc-title">
                    공고 본문
                  </h2>
                </div>
                <div className="hk-field">
                  <label className="hk-label" htmlFor="job-desc">
                    주요 업무, 자격 요건, 우대 사항
                  </label>
                  <textarea
                    className="hk-textarea dym-tall"
                    id="job-desc"
                    value={desc}
                    maxLength={50000}
                    aria-describedby="job-desc-help"
                    onChange={(e) => setDesc(e.target.value)}
                  />
                  <p className="hk-help" id="job-desc-help">
                    적합도 계산에 쓰입니다. 본문을 고치면 저장할 때 다시 계산합니다.
                  </p>
                </div>
                <div className="hk-cluster">
                  <button type="button" className="hk-btn" disabled={!descDirty} aria-busy={busy === 'desc' || undefined} onClick={saveDescription}>
                    본문 저장
                  </button>
                </div>
              </section>
            </>
          )}
        </div>
      </div>

      <FormDialog
        open={dialog === 'collect'}
        title="원티드에서 가져오기"
        submitLabel="공고 가져오기"
        busy={busy === 'collect'}
        error={dialogError}
        onClose={() => setDialog(null)}
        onSubmit={onCollect}
      >
        <p>검색어로 원티드 공고를 찾아 목록에 넣습니다. 이미 있는 공고는 건너뜁니다.</p>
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
        title="공고 직접 추가"
        submitLabel="공고 추가"
        busy={busy === 'add'}
        error={dialogError}
        onClose={() => setDialog(null)}
        onSubmit={onCreate}
      >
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
      </FormDialog>
    </div>
  );
}
