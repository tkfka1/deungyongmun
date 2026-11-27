import { useEffect, useState, type FormEvent } from 'react';
import type { JobPosting } from '../../shared/job.js';
import { errorMessage, jobsApi, type JobDetail, type JobListFilter } from './api';

export interface JobsViewProps {
  /** "이 공고에 맞춰 이력서 고치기" → 이력서 탭으로 이동 */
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

function fitKind(score: number | null): 'none' | 'high' | 'mid' | 'low' {
  if (score === null) return 'none';
  if (score >= 70) return 'high';
  if (score >= 40) return 'mid';
  return 'low';
}

function FitBadge({ score }: { score: number | null }) {
  return <span className={`jb-fit jb-fit-${fitKind(score)}`}>{score === null ? '미계산' : `적합 ${score}`}</span>;
}

function sourceLabel(source: string): string {
  if (source === 'wanted') return '원티드';
  if (source === 'manual') return '직접 추가';
  return source;
}

function parseYears(raw: string): number | undefined {
  const t = raw.trim();
  if (!t) return undefined;
  if (!/^-?\d+$/.test(t)) throw new Error('경력 연차는 비우거나 -1(전체), 0~30 사이 정수여야 합니다.');
  const n = Number(t);
  if (n < -1 || n > 30) throw new Error('경력 연차는 비우거나 -1(전체), 0~30 사이 정수여야 합니다.');
  return n;
}

export function JobsView({ onTailor }: JobsViewProps) {
  const [keyword, setKeyword] = useState('');
  const [maxPages, setMaxPages] = useState(1);
  const [years, setYears] = useState('');
  const [filter, setFilter] = useState<JobListFilter>('all');
  const [sort, setSort] = useState<'recent' | 'fit'>('recent');
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [jobs, setJobs] = useState<JobPosting[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [desc, setDesc] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [busy, setBusy] = useState<string | null>(null);
  const [listTick, setListTick] = useState(0);
  const [detailTick, setDetailTick] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setQ(qInput), 250);
    return () => clearTimeout(t);
  }, [qInput]);

  useEffect(() => {
    let cancel = false;
    jobsApi
      .list(filter, q, sort)
      .then((rows) => {
        if (!cancel) setJobs(rows);
      })
      .catch((err) => {
        if (!cancel) setError(errorMessage(err));
      });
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
        if (!cancel) setError(errorMessage(err));
      });
    return () => {
      cancel = true;
    };
  }, [selectedId, detailTick]);

  const showing = detail && detail.id === selectedId ? detail : null;
  const descDirty = !!showing && desc !== showing.description;

  async function run(name: string, work: () => Promise<void>) {
    setBusy(name);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  function onCollect(e: FormEvent) {
    e.preventDefault();
    const kw = keyword.trim();
    if (!kw) {
      setError('검색어를 입력하세요.');
      return;
    }
    void run('collect', async () => {
      const y = parseYears(years);
      const result = await jobsApi.collect(kw, maxPages, y);
      const extra = result.errors.length ? ` ${result.errors.join(' ')}` : '';
      setNotice(`${result.added}건을 추가하고 ${result.skipped}건은 건너뛰었습니다.${extra}`);
      setListTick((n) => n + 1);
    });
  }

  function onCreate(e: FormEvent) {
    e.preventDefault();
    const company = draft.company.trim();
    const title = draft.title.trim();
    const description = draft.description.trim();
    if (!company || !title || !description) {
      setError('회사명, 공고명, 본문이 필요합니다.');
      return;
    }
    const url = draft.url.trim();
    if (url && !/^https?:\/\//i.test(url)) {
      setError('원문 주소는 http(s)로 시작해야 합니다.');
      return;
    }
    void run('add', async () => {
      const job = await jobsApi.create({
        company,
        title,
        description,
        location: draft.location.trim() || undefined,
        experience: draft.experience.trim() || undefined,
        url: url || undefined,
      });
      setDraft(EMPTY_DRAFT);
      setAddOpen(false);
      setSelectedId(job.id);
      setNotice('공고를 추가했습니다.');
      setListTick((n) => n + 1);
    });
  }

  function onRescore() {
    void run('rescore', async () => {
      const result = await jobsApi.rescore();
      setNotice(`이력서 기준으로 ${result.rescored}건의 적합도를 다시 계산했습니다.`);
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
      setNotice('본문을 저장하고 적합도를 다시 계산했습니다.');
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
      setNotice('지원 현황에 넣었습니다.');
    });
  }

  function removeJob() {
    if (!showing) return;
    if (!window.confirm(`「${showing.company}」 ${showing.title} 공고를 삭제할까요?`)) return;
    void run('delete', async () => {
      await jobsApi.remove(showing.id);
      setSelectedId(null);
      setDetail(null);
      setListTick((n) => n + 1);
      setNotice('공고를 삭제했습니다.');
    });
  }

  function setField<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  return (
    <div className="jb-view">
      <div className="jb-toolbar">
        <form className="jb-collect" onSubmit={onCollect}>
          <input
            className="jb-keyword"
            value={keyword}
            maxLength={50}
            placeholder="검색어 (예: 백엔드)"
            aria-label="원티드 검색어"
            onChange={(e) => setKeyword(e.target.value)}
          />
          <label className="jb-field jb-inline">
            페이지
            <select value={maxPages} aria-label="가져올 페이지 수" onChange={(e) => setMaxPages(Number(e.target.value))}>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label className="jb-field jb-inline">
            경력(년)
            <input value={years} inputMode="numeric" placeholder="전체" aria-label="경력 연차" onChange={(e) => setYears(e.target.value)} />
          </label>
          <button className="jb-btn jb-primary" type="submit" disabled={busy === 'collect'}>
            {busy === 'collect' ? '가져오는 중…' : '원티드에서 가져오기'}
          </button>
        </form>
        <button type="button" className={addOpen ? 'jb-btn jb-on' : 'jb-btn'} onClick={() => setAddOpen((v) => !v)}>
          직접 추가
        </button>
        <button type="button" className="jb-btn" disabled={busy === 'rescore'} onClick={onRescore}>
          {busy === 'rescore' ? '계산 중…' : '다시 채점'}
        </button>
      </div>

      {error && (
        <div className="jb-banner jb-banner-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="닫기">
            ×
          </button>
        </div>
      )}
      {notice && (
        <div className="jb-banner jb-banner-ok">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="닫기">
            ×
          </button>
        </div>
      )}

      {addOpen && (
        <form className="jb-add" onSubmit={onCreate}>
          <div className="jb-grid">
            <label className="jb-field">
              회사명 *
              <input required maxLength={200} value={draft.company} onChange={(e) => setField('company', e.target.value)} />
            </label>
            <label className="jb-field">
              공고명 *
              <input required maxLength={300} value={draft.title} onChange={(e) => setField('title', e.target.value)} />
            </label>
            <label className="jb-field">
              근무지
              <input maxLength={200} value={draft.location} onChange={(e) => setField('location', e.target.value)} />
            </label>
            <label className="jb-field">
              경력
              <input maxLength={200} placeholder="예: 경력 3~7년" value={draft.experience} onChange={(e) => setField('experience', e.target.value)} />
            </label>
            <label className="jb-field jb-span2">
              원문 주소
              <input maxLength={2000} placeholder="https://" value={draft.url} onChange={(e) => setField('url', e.target.value)} />
            </label>
            <label className="jb-field jb-span2">
              본문 *
              <textarea required rows={5} maxLength={50000} value={draft.description} onChange={(e) => setField('description', e.target.value)} />
            </label>
          </div>
          <div className="jb-actions">
            <button className="jb-btn jb-primary" type="submit" disabled={busy === 'add'}>
              {busy === 'add' ? '추가 중…' : '추가'}
            </button>
            <button type="button" className="jb-btn" onClick={() => setAddOpen(false)}>
              닫기
            </button>
          </div>
        </form>
      )}

      <div className="jb-body">
        <aside className="jb-list">
          <div className="jb-filters">
            {FILTERS.map((f) => (
              <button key={f.id} type="button" className={filter === f.id ? 'jb-filter jb-on' : 'jb-filter'} onClick={() => setFilter(f.id)}>
                {f.label}
              </button>
            ))}
          </div>
          <div className="jb-list-tools">
            <input value={qInput} placeholder="회사, 공고, 지역 검색" aria-label="공고 검색" onChange={(e) => setQInput(e.target.value)} />
            <button type="button" className={sort === 'recent' ? 'jb-filter jb-on' : 'jb-filter'} onClick={() => setSort('recent')}>
              최신
            </button>
            <button type="button" className={sort === 'fit' ? 'jb-filter jb-on' : 'jb-filter'} onClick={() => setSort('fit')}>
              적합도
            </button>
          </div>
          {jobs.length === 0 ? (
            <p className="jb-empty">공고가 없습니다. 원티드에서 가져오거나 직접 추가하세요.</p>
          ) : (
            <div className="jb-cards">
              {jobs.map((job) => (
                <button
                  key={job.id}
                  type="button"
                  className={job.id === selectedId ? 'jb-card jb-on' : 'jb-card'}
                  onClick={() => setSelectedId(job.id)}
                >
                  <span className="jb-card-top">
                    <strong className="jb-company">{job.company}</strong>
                    <FitBadge score={job.fitScore} />
                  </span>
                  <span className="jb-title">{job.title}</span>
                  <span className="jb-meta">
                    {job.location && <span>{job.location}</span>}
                    {job.experience && <span>{job.experience}</span>}
                    <span>{STATUS_LABEL[job.status]}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </aside>

        <section className="jb-detail">
          {!selectedId && <p className="jb-empty">왼쪽에서 공고를 고르세요.</p>}
          {selectedId && !showing && <p className="jb-empty">불러오는 중…</p>}
          {showing && (
            <>
              <header className="jb-detail-head">
                <div>
                  <p className="jb-kicker">
                    {sourceLabel(showing.source)} · {STATUS_LABEL[showing.status]}
                  </p>
                  <h2>{showing.company}</h2>
                  <p className="jb-title">{showing.title}</p>
                  <p className="jb-meta">
                    {showing.location && <span>{showing.location}</span>}
                    {showing.experience && <span>{showing.experience}</span>}
                  </p>
                </div>
                <FitBadge score={showing.fit?.score ?? showing.fitScore} />
              </header>

              <div className="jb-actions">
                <button type="button" className="jb-btn jb-primary" onClick={() => onTailor(showing.id)}>
                  이 공고에 맞춰 이력서 고치기
                </button>
                {showing.url && (
                  <a className="jb-btn" href={showing.url} target="_blank" rel="noopener noreferrer">
                    원문 보기
                  </a>
                )}
                <button
                  type="button"
                  className={showing.status === 'saved' ? 'jb-btn jb-on' : 'jb-btn'}
                  disabled={busy === 'status'}
                  onClick={() => setStatus(showing.status === 'saved' ? 'new' : 'saved')}
                >
                  저장
                </button>
                <button
                  type="button"
                  className={showing.status === 'hidden' ? 'jb-btn jb-on' : 'jb-btn'}
                  disabled={busy === 'status'}
                  onClick={() => setStatus(showing.status === 'hidden' ? 'new' : 'hidden')}
                >
                  {showing.status === 'hidden' ? '숨김 해제' : '숨기기'}
                </button>
                <button type="button" className="jb-btn" disabled={!!showing.application || busy === 'apply'} onClick={addToTracker}>
                  {showing.application ? '지원 현황에 있음' : '지원 현황에 추가'}
                </button>
                <button type="button" className="jb-btn jb-danger" disabled={busy === 'delete'} onClick={removeJob}>
                  삭제
                </button>
              </div>

              <div className="jb-fitbox">
                <h3>키워드</h3>
                {!showing.fit && <p className="jb-hint">비교할 이력서가 없으면 적합도를 계산하지 않습니다.</p>}
                {showing.fit && (
                  <>
                    <p className="jb-hint">
                      맞는 키워드 {showing.fit.matched.length} · 빠진 키워드 {showing.fit.missing.length}
                      {showing.fit.requiredYears !== null && ` · 요구 경력 ${showing.fit.requiredYears}년`}
                      {showing.fit.resumeYears !== null && ` · 내 경력 약 ${showing.fit.resumeYears}년`}
                    </p>
                    <div className="jb-tags" aria-label="맞는 키워드">
                      {showing.fit.matched.length === 0 && <span className="jb-hint">맞는 키워드가 없습니다.</span>}
                      {showing.fit.matched.map((name) => (
                        <span key={name} className="jb-tag jb-tag-ok">
                          {name}
                        </span>
                      ))}
                    </div>
                    <div className="jb-tags" aria-label="빠진 키워드">
                      {showing.fit.missing.map((name) => (
                        <span key={name} className="jb-tag jb-tag-miss">
                          {name}
                        </span>
                      ))}
                    </div>
                    {showing.fit.notes.length > 0 && (
                      <ul className="jb-notes">
                        {showing.fit.notes.map((note) => (
                          <li key={note}>{note}</li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </div>

              <label className="jb-field">
                공고 본문
                <textarea
                  className="jb-desc"
                  value={desc}
                  maxLength={50000}
                  placeholder="주요 업무, 자격 요건, 우대 사항을 붙여 넣으세요. 적합도 계산에 쓰입니다."
                  onChange={(e) => setDesc(e.target.value)}
                />
              </label>
              <div className="jb-actions">
                <button type="button" className="jb-btn jb-primary" disabled={!descDirty || busy === 'desc'} onClick={saveDescription}>
                  {busy === 'desc' ? '저장 중…' : '본문 저장'}
                </button>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
