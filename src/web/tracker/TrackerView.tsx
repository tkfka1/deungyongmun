import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useDialogs } from '../ui/dialogs';
import { FormDialog } from '../ui/FormDialog';
import { Icon } from '../ui/Icon';
import { toast } from '../ui/hk';
import { ErrorBanner } from '../ui/parts';
import { href } from '../ui/route';
import { APPLICATION_STATUSES, errorMessage, jobsApi, type Application, type ApplicationStatus } from '../jobs/api';

const DONE: ApplicationStatus[] = ['최종 합격', '불합격', '보류'];
const INTERVIEW: ApplicationStatus[] = ['1차 면접', '2차 면접'];

function StatusBadge({ status }: { status: ApplicationStatus }) {
  const tone = status === '최종 합격' ? ' hk-badge--success' : status === '불합격' ? ' hk-badge--danger' : status === '보류' ? ' hk-badge--warning' : '';
  return <span className={`hk-badge${tone}`}>{status}</span>;
}

export function TrackerView() {
  const [items, setItems] = useState<Application[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<ApplicationStatus | 'all'>('all');
  const [editing, setEditing] = useState<Application | null>(null);

  async function load() {
    try {
      setItems(await jobsApi.applications());
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const counts = useMemo(() => {
    const m = new Map<ApplicationStatus, number>();
    for (const a of items) m.set(a.status, (m.get(a.status) ?? 0) + 1);
    return m;
  }, [items]);
  const active = items.filter((a) => !DONE.includes(a.status)).length;
  const interviews = items.filter((a) => INTERVIEW.includes(a.status)).length;
  const shown = filter === 'all' ? items : items.filter((a) => a.status === filter);

  return (
    <div className="hk-content">
      <div className="hk-page-header">
        <div className="hk-page-header__text">
          <h1>지원 현황</h1>
          <p className="hk-page-header__desc">지원한 회사를 단계별로 관리합니다. 공고 화면에서 「지원 현황에 추가」를 누르면 여기에 들어옵니다.</p>
        </div>
        <div className="hk-page-header__actions">
          <button type="button" className="hk-btn" onClick={() => void load()}>
            <Icon name="refresh" small />
            새로고침
          </button>
        </div>
      </div>

      {error && <ErrorBanner message={error} onClose={() => setError(null)} />}

      <div className="hk-grid dym-kpis">
        <div className="hk-card">
          <p className="hk-card__meta">전체 지원</p>
          <p className="hk-card__value">{items.length}건</p>
        </div>
        <div className="hk-card">
          <p className="hk-card__meta">진행 중</p>
          <p className="hk-card__value">{active}건</p>
        </div>
        <div className="hk-card">
          <p className="hk-card__meta">면접 단계</p>
          <p className="hk-card__value">{interviews}건</p>
        </div>
        <div className="hk-card">
          <p className="hk-card__meta">최종 합격</p>
          <p className="hk-card__value">{counts.get('최종 합격') ?? 0}건</p>
        </div>
      </div>

      <section className="hk-panel" aria-labelledby="apps-title">
        <div className="hk-panel__header">
          <h2 className="hk-panel__title" id="apps-title">
            지원 기록
          </h2>
        </div>
        <div className="hk-chips" role="group" aria-label="단계로 거르기">
          <button type="button" className="hk-chip" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
            전체 {items.length}
          </button>
          {APPLICATION_STATUSES.filter((s) => counts.get(s)).map((s) => (
            <button key={s} type="button" className="hk-chip" aria-pressed={filter === s} onClick={() => setFilter(s)}>
              {s} {counts.get(s)}
            </button>
          ))}
        </div>
        {loading ? (
          <div className="hk-stack hk-gap-2" aria-hidden="true">
            <span className="hk-skeleton dym-w-70" />
            <span className="hk-skeleton dym-w-90" />
          </div>
        ) : shown.length === 0 ? (
          <div className="hk-empty">
            <Icon name="chart" />
            <h3 className="hk-empty__title">아직 지원 기록이 없습니다</h3>
            <p className="hk-empty__desc">공고 화면에서 「지원 현황에 추가」를 누르면 단계와 다음 할 일을 여기에서 관리할 수 있습니다.</p>
            <div className="hk-empty__actions">
              <a className="hk-btn" href={href('jobs')}>
                공고 보러 가기
              </a>
            </div>
          </div>
        ) : (
          <ul className="hk-list">
            {shown.map((app) => (
              <li key={app.id} className="hk-list__item">
                <div className="hk-list__main">
                  <span className="hk-list__title">{app.company}</span>
                  <span className="hk-list__meta dym-clamp">{app.title}</span>
                  {(app.appliedAt || app.nextStep) && (
                    <span className="hk-list__meta">
                      {[app.appliedAt && `지원일 ${app.appliedAt}`, app.nextStep && `다음: ${app.nextStep}`].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </div>
                <StatusBadge status={app.status} />
                <button
                  className="hk-btn hk-btn--icon"
                  type="button"
                  aria-label={`${app.company} 지원 기록 편집`}
                  data-hk-tooltip=""
                  onClick={() => setEditing(app)}
                >
                  <Icon name="pencil" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {editing && (
        <EditDialog
          app={editing}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            setItems((rows) => rows.map((row) => (row.id === next.id ? next : row)));
            setEditing(null);
            toast('지원 기록을 저장했습니다.');
          }}
          onDeleted={(id) => {
            setItems((rows) => rows.filter((row) => row.id !== id));
            setEditing(null);
            toast('지원 기록을 삭제했습니다.');
          }}
        />
      )}
    </div>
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
      body: `「${app.company}」 ${app.title} 지원 기록과 메모를 삭제합니다. 공고는 남습니다.`,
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
