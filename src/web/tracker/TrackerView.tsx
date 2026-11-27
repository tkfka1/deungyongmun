import { useEffect, useState } from 'react';
import { APPLICATION_STATUSES, errorMessage, jobsApi, type Application, type ApplicationStatus } from '../jobs/api';

const COLUMN_CLASS: Partial<Record<ApplicationStatus, string>> = {
  '최종 합격': 'jb-col jb-col-won',
  불합격: 'jb-col jb-col-lost',
  보류: 'jb-col jb-col-hold',
};

export function TrackerView() {
  const [items, setItems] = useState<Application[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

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

  function replace(next: Application) {
    setItems((rows) => rows.map((row) => (row.id === next.id ? next : row)));
  }

  function remove(id: string) {
    setItems((rows) => rows.filter((row) => row.id !== id));
  }

  return (
    <div className="jb-view">
      <div className="jb-toolbar">
        <h2 className="jb-heading">지원 현황</h2>
        <span className="jb-hint">{loading ? '불러오는 중…' : `${items.length}건`}</span>
        <button type="button" className="jb-btn" onClick={() => void load()}>
          새로고침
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
      {!loading && items.length === 0 && (
        <p className="jb-hint jb-pad">아직 지원 기록이 없습니다. 공고 탭에서 「지원 현황에 추가」를 누르세요.</p>
      )}
      <div className="jb-board">
        {APPLICATION_STATUSES.map((status) => {
          const cards = items.filter((row) => row.status === status);
          return (
            <section key={status} className={COLUMN_CLASS[status] ?? 'jb-col'}>
              <header className="jb-col-head">
                <h3>{status}</h3>
                <span className="jb-count">{cards.length}</span>
              </header>
              <div className="jb-col-body">
                {cards.length === 0 && <p className="jb-empty">없음</p>}
                {cards.map((app) => (
                  <TrackerCard key={app.id} app={app} onChange={replace} onDelete={remove} onError={setError} />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function TrackerCard({
  app,
  onChange,
  onDelete,
  onError,
}: {
  app: Application;
  onChange: (next: Application) => void;
  onDelete: (id: string) => void;
  onError: (message: string) => void;
}) {
  const [note, setNote] = useState(app.note);
  const [nextStep, setNextStep] = useState(app.nextStep);
  const [appliedAt, setAppliedAt] = useState(app.appliedAt ?? '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setNote(app.note);
    setNextStep(app.nextStep);
    setAppliedAt(app.appliedAt ?? '');
  }, [app]);

  const index = APPLICATION_STATUSES.indexOf(app.status);
  const prev = index > 0 ? APPLICATION_STATUSES[index - 1] : null;
  const next = index >= 0 && index < APPLICATION_STATUSES.length - 1 ? APPLICATION_STATUSES[index + 1] : null;
  const dirty = note !== app.note || nextStep !== app.nextStep || (appliedAt || null) !== app.appliedAt;

  async function move(status: ApplicationStatus) {
    if (status === app.status || busy) return;
    setBusy(true);
    try {
      onChange(await jobsApi.patchApplication(app.id, { status }));
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    try {
      onChange(await jobsApi.patchApplication(app.id, { note, nextStep, appliedAt: appliedAt || null }));
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm(`「${app.company}」 ${app.title} 지원 기록을 삭제할까요?`)) return;
    setBusy(true);
    try {
      await jobsApi.deleteApplication(app.id);
      onDelete(app.id);
    } catch (err) {
      onError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <article className="jb-tcard">
      <strong className="jb-company">{app.company}</strong>
      <p className="jb-title">{app.title}</p>
      <div className="jb-moves">
        <button type="button" className="jb-btn jb-mini" disabled={!prev || busy} onClick={() => prev && void move(prev)}>
          ← {prev ?? '이전'}
        </button>
        <button type="button" className="jb-btn jb-mini" disabled={!next || busy} onClick={() => next && void move(next)}>
          {next ?? '다음'} →
        </button>
      </div>
      <label className="jb-field">
        단계
        <select value={app.status} disabled={busy} onChange={(e) => void move(e.target.value as ApplicationStatus)}>
          {APPLICATION_STATUSES.map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </select>
      </label>
      <label className="jb-field">
        지원일
        <input type="date" value={appliedAt} onChange={(e) => setAppliedAt(e.target.value)} />
      </label>
      <label className="jb-field">
        다음 할 일
        <input maxLength={500} value={nextStep} placeholder="예: 12/3 면접" onChange={(e) => setNextStep(e.target.value)} />
      </label>
      <label className="jb-field">
        메모
        <textarea maxLength={5000} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="jb-actions">
        <button type="button" className="jb-btn jb-primary" disabled={!dirty || busy} onClick={() => void save()}>
          저장
        </button>
        <button type="button" className="jb-btn jb-danger" disabled={busy} onClick={() => void remove()}>
          삭제
        </button>
      </div>
    </article>
  );
}
