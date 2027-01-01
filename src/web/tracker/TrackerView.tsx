import { useEffect, useState, type FormEvent } from 'react';
import { useDialogs } from '../ui/dialogs';
import { FormDialog } from '../ui/FormDialog';
import { Icon } from '../ui/Icon';
import { toast } from '../ui/hk';
import { ErrorBanner } from '../ui/parts';
import { href, go } from '../ui/route';
import {
  APPLICATION_STATUSES,
  errorMessage,
  jobsApi,
  type Application,
  type ApplicationStatus,
  type ApplicationSummary,
  type ApplicationDetail,
} from '../jobs/api';
import { Versions } from './Versions';
import './tracker.css';

const DONE: ApplicationStatus[] = ['최종 합격', '불합격', '보류', '보관'];
const INTERVIEW: ApplicationStatus[] = ['1차 면접', '2차 면접'];

function StatusBadge({ status }: { status: ApplicationStatus }) {
  const tone = status === '최종 합격' ? ' hk-badge--success' : status === '불합격' ? ' hk-badge--danger' : status === '보류' ? ' hk-badge--warning' : '';
  return <span className={`hk-badge${tone}`}>{status}</span>;
}

export function TrackerView({ selectedId }: { selectedId: string | null }) {
  const [items, setItems] = useState<ApplicationSummary[]>([]);
  const [detail, setDetail] = useState<ApplicationDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Application | null>(null);
  const [query, setQuery] = useState('');
  const [stage, setStage] = useState('');
  const [refresh, setRefresh] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 새로고침 버튼을 누르면 다시 읽는다.
  useEffect(() => {
    let live = true;
    setLoading(true);
    setEditing(null);
    setError(null);
    async function load() {
      if (selectedId) {
        const current = await jobsApi.application(selectedId);
        if (live) setDetail(current);
      } else {
        const rows = await jobsApi.applications();
        if (live) setItems(rows);
      }
    }
    void load()
      .catch((e) => {
        if (live) setError(errorMessage(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [selectedId, refresh]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 목록과 상세 사이를 이동할 때만 맨 위로 돌아간다.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [selectedId]);

  const q = query.trim().toLowerCase();
  const visible = items.filter((app) => (!stage || app.status === stage) && `${app.company} ${app.title}`.toLowerCase().includes(q));
  const current = detail?.id === selectedId ? detail : null;
  const reload = (
    <button type="button" className="hk-btn hk-btn--sm" disabled={loading} onClick={() => setRefresh((n) => n + 1)}>
      <Icon name="refresh" small /> 새로고침
    </button>
  );
  return (
    <main id="main" className="dym-page dym-tracker">
      <div className="dym-head">
        {selectedId ? (
          <a className="dym-tracker__back" href={href('tracker')}>
            <Icon name="chevron-left" small /> 지원 공고 목록
          </a>
        ) : (
          <h1>지원 공고</h1>
        )}
        {reload}
      </div>
      {error && <ErrorBanner message={error} />}
      {loading ? (
        <div className="hk-stack hk-gap-2" role="status">
          <span className="hk-visually-hidden">지원 공고를 불러오고 있습니다.</span>
          <span className="hk-skeleton dym-w-70" />
          <span className="hk-skeleton dym-w-90" />
        </div>
      ) : (
        !error &&
        (selectedId ? (
          current && (
            <>
              <div className="dym-head dym-tracker__detail">
                <div>
                  <h1>{current.title}</h1>
                  <div className="hk-cluster">
                    <strong>{current.company}</strong>
                    <StatusBadge status={current.status} />
                    {current.submittedVersion && <span className="hk-badge">제출본 v{current.submittedVersion}</span>}
                    {current.appliedAt && <span>지원일 {current.appliedAt}</span>}
                  </div>
                </div>
                <div className="hk-cluster">
                  {current.jobId && (
                    <a className="hk-btn" href={href('jobs', current.jobId)}>
                      <Icon name="briefcase" small /> 공고 보기
                    </a>
                  )}
                  <a className="hk-btn" href={href('interviews', 'new', current.jobId, current.id)}>
                    <Icon name="message" small /> 모의면접
                  </a>
                  <button type="button" className="hk-btn" onClick={() => setEditing(current)}>
                    <Icon name="pencil" small /> 지원 기록 편집
                  </button>
                </div>
              </div>
              {(current.nextStep || current.note) && (
                <div className="dym-tracker__notes">
                  {current.nextStep && (
                    <p>
                      <strong>다음 할 일</strong> {current.nextStep}
                    </p>
                  )}
                  {current.note && (
                    <details>
                      <summary>지원 메모</summary>
                      <p>{current.note}</p>
                    </details>
                  )}
                </div>
              )}
              <Versions key={current.id} app={current} onSaved={setDetail} />
            </>
          )
        ) : items.length === 0 ? (
          <div className="hk-empty hk-panel">
            <Icon name="briefcase" />
            <h2 className="hk-empty__title">아직 지원 기록이 없습니다</h2>
            <p className="hk-empty__desc">공고에서 「지원」을 누르면 이곳에서 지원 단계와 이력서 버전을 관리할 수 있습니다.</p>
            <div className="hk-empty__actions">
              <a className="hk-btn" href={href('jobs')}>
                공고 보러 가기
              </a>
            </div>
          </div>
        ) : (
          <>
            <dl className="dym-stats">
              <div>
                <dt>전체</dt>
                <dd>{items.length}</dd>
              </div>
              <div>
                <dt>진행 중</dt>
                <dd>{items.filter((a) => !DONE.includes(a.status)).length}</dd>
              </div>
              <div>
                <dt>면접 단계</dt>
                <dd>{items.filter((a) => INTERVIEW.includes(a.status)).length}</dd>
              </div>
              <div>
                <dt>최종 합격</dt>
                <dd>{items.filter((a) => a.status === '최종 합격').length}</dd>
              </div>
            </dl>
            <div className="dym-tracker__filters">
              <input
                className="hk-input"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="회사명이나 직무로 검색"
                aria-label="지원 공고 검색"
              />
              <div className="hk-select">
                <select aria-label="지원 단계" value={stage} onChange={(e) => setStage(e.target.value)}>
                  <option value="">모든 단계</option>
                  {APPLICATION_STATUSES.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </div>
            </div>
            {visible.length ? (
              <div>
                <div className="dym-app-list__head" aria-hidden="true">
                  <span>회사 · 직무</span>
                  <span>지원 단계</span>
                  <span>지원일</span>
                  <span>다음 할 일</span>
                  <span>이력서</span>
                </div>
                <ul className="dym-app-list" aria-label="지원 공고 목록">
                  {visible.map((app) => (
                    <li key={app.id}>
                      <a href={href('tracker', app.id)}>
                        <span className="dym-role">
                          <span className="dym-role__company">{app.company}</span>
                          <strong>{app.title}</strong>
                        </span>
                        <StatusBadge status={app.status} />
                        <span className="dym-app-list__date">{app.appliedAt || '미입력'}</span>
                        <span className="dym-clamp">{app.nextStep || '—'}</span>
                        <span className="dym-app-list__version">
                          {app.submittedVersion ? (
                            <span className="dym-app-list__submitted">
                              <strong>제출본 v{app.submittedVersion}</strong>
                              {app.versionCount !== app.submittedVersion && <span className="hk-text-muted">최신 v{app.versionCount}</span>}
                            </span>
                          ) : app.versionCount ? (
                            <>
                              <Icon name="file" small /> v{app.versionCount}
                            </>
                          ) : (
                            '이력서 추가'
                          )}
                          <Icon name="chevron-right" small />
                        </span>
                      </a>
                      <button
                        className="hk-btn hk-btn--icon hk-btn--ghost"
                        type="button"
                        aria-label={`${app.company} 지원 기록 편집`}
                        onClick={() => setEditing(app)}
                      >
                        <Icon name="pencil" small />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="hk-empty">
                <p>조건에 맞는 지원 공고가 없습니다.</p>
                <button
                  type="button"
                  className="hk-btn"
                  onClick={() => {
                    setStage('');
                    setQuery('');
                  }}
                >
                  필터 해제
                </button>
              </div>
            )}
          </>
        ))
      )}
      {editing && (
        <EditDialog
          app={editing}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            setItems((rows) => rows.map((row) => (row.id === next.id ? { ...row, ...next } : row)));
            setDetail((prev) => (prev?.id === next.id ? { ...prev, ...next } : prev));
            setEditing(null);
            toast('지원 기록을 저장했습니다.');
          }}
          onDeleted={(id) => {
            setItems((rows) => rows.filter((row) => row.id !== id));
            setDetail(null);
            setEditing(null);
            if (selectedId) go('tracker', null, { replace: true });
            toast('지원 기록을 삭제했습니다.');
          }}
        />
      )}
    </main>
  );
}

function EditDialog({
  app,
  onClose,
  onSaved,
  onDeleted,
}: {
  app: Application;
  onClose: () => void;
  onSaved: (next: Application) => void;
  onDeleted: (id: string) => void;
}) {
  const dialogs = useDialogs();
  const [status, setStatus] = useState<ApplicationStatus>(app.status);
  const [note, setNote] = useState(app.note);
  const [nextStep, setNextStep] = useState(app.nextStep);
  const [appliedAt, setAppliedAt] = useState(app.appliedAt ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSaved(await jobsApi.patchApplication(app.id, { status, note, nextStep, appliedAt: appliedAt || null }));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  async function remove() {
    const ok = await dialogs.confirm({
      title: '지원 기록을 삭제할까요?',
      body: `「${app.company}」 ${app.title} 지원 기록과 메모, 이력서 버전을 모두 삭제합니다. 공고와 보관함 원본은 남습니다.`,
      action: '삭제',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await jobsApi.deleteApplication(app.id);
      onDeleted(app.id);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <FormDialog open title={`${app.company} 지원 기록`} submitLabel="변경 사항 저장" busy={busy} error={error} onClose={onClose} onSubmit={(e) => void save(e)}>
      <p>{app.title}</p>
      <div className="hk-field">
        <label className="hk-label" htmlFor="app-status">
          단계
        </label>
        <div className="hk-select">
          <select id="app-status" value={status} onChange={(e) => setStatus(e.target.value as ApplicationStatus)}>
            {APPLICATION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="hk-field">
        <label className="hk-label" htmlFor="app-date">
          지원일 <span className="hk-label__optional">(선택)</span>
        </label>
        <input className="hk-input" id="app-date" type="date" value={appliedAt} onChange={(e) => setAppliedAt(e.target.value)} />
      </div>
      <div className="hk-field">
        <label className="hk-label" htmlFor="app-next">
          다음 할 일 <span className="hk-label__optional">(선택)</span>
        </label>
        <input
          className="hk-input"
          id="app-next"
          maxLength={500}
          value={nextStep}
          placeholder="예: 12/3 1차 면접"
          onChange={(e) => setNextStep(e.target.value)}
        />
      </div>
      <div className="hk-field">
        <label className="hk-label" htmlFor="app-note">
          메모 <span className="hk-label__optional">(선택)</span>
        </label>
        <textarea className="hk-textarea" id="app-note" maxLength={5000} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <div>
        <button className="hk-btn hk-btn--danger-subtle hk-btn--sm" type="button" disabled={busy} onClick={() => void remove()}>
          <Icon name="trash" small />
          지원 기록 삭제
        </button>
      </div>
    </FormDialog>
  );
}
