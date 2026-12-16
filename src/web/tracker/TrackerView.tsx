import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useDialogs } from '../ui/dialogs';
import { FormDialog } from '../ui/FormDialog';
import { Icon } from '../ui/Icon';
import { toast } from '../ui/hk';
import { Row } from '../ui/browse';
import { ErrorBanner } from '../ui/parts';
import { href } from '../ui/route';
import { APPLICATION_STATUSES, errorMessage, jobsApi, type Application, type ApplicationStatus } from '../jobs/api';

const DONE: ApplicationStatus[] = ['최종 합격', '불합격', '보류', '보관'];
const INTERVIEW: ApplicationStatus[] = ['1차 면접', '2차 면접'];
const STAGES = APPLICATION_STATUSES.filter((status) => status !== '보관');

function StatusBadge({ status }: { status: ApplicationStatus }) {
  const tone = status === '최종 합격' ? ' hk-badge--success' : status === '불합격' ? ' hk-badge--danger' : status === '보류' ? ' hk-badge--warning' : '';
  return <span className={`hk-badge${tone}`}>{status}</span>;
}

export function TrackerView() {
  const [items, setItems] = useState<Application[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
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

  return (
    <main id="main" className="dym-page dym-page--flush dym-tracker">
      <div className="dym-page">
        <div className="dym-head">
          <div>
            <h1>지원 현황</h1>
          </div>
          <button type="button" className="hk-btn" onClick={() => void load()}>
            <Icon name="refresh" small />
            새로고침
          </button>
        </div>
        {error && <ErrorBanner message={error} onClose={() => setError(null)} />}
        <dl className="dym-stats">
          <div>
            <dt>전체 지원</dt>
            <dd>{items.length - (counts.get('보관') ?? 0)}</dd>
          </div>
          <div>
            <dt>진행 중</dt>
            <dd>{active}</dd>
          </div>
          <div>
            <dt>면접 단계</dt>
            <dd>{interviews}</dd>
          </div>
          <div>
            <dt>최종 합격</dt>
            <dd>{counts.get('최종 합격') ?? 0}</dd>
          </div>
        </dl>
        {loading && (
          <div className="hk-stack hk-gap-2" aria-hidden="true">
            <span className="hk-skeleton dym-w-70" />
            <span className="hk-skeleton dym-w-90" />
          </div>
        )}
        {!loading && items.length === 0 && (
          <div className="hk-empty hk-panel">
            <Icon name="chart" />
            <h2 className="hk-empty__title">아직 지원 기록이 없습니다</h2>
            <p className="hk-empty__desc">공고에서 「지원 현황에 추가」를 누르세요.</p>
            <div className="hk-empty__actions">
              <a className="hk-btn" href={href('jobs')}>
                공고 보러 가기
              </a>
            </div>
          </div>
        )}
      </div>
      <div className="dym-rows dym-rows--plain">
        {APPLICATION_STATUSES.filter((st) => counts.get(st)).map((st, i) => (
          <Row key={st} id={`stage-${i}`} title={`${st} ${counts.get(st)}`}>
            {items
              .filter((a) => a.status === st)
              .map((app) => (
                <li key={app.id}>
                  <button className="dym-card dym-card--button" type="button" aria-label={`${app.company} 지원 기록 편집`} onClick={() => setEditing(app)}>
                    <div className="dym-card__art">
                      <span className="dym-card__mark" aria-hidden="true">
                        門
                      </span>
                      <span className="dym-card__brand">{app.company}</span>
                      <span className="dym-card__sub">{app.title}</span>
                    </div>
                    {st !== '보관' && (
                      <div className="dym-progress" aria-hidden="true">
                        <span style={{ inlineSize: `${((STAGES.indexOf(st) + 1) / STAGES.length) * 100}%` }} />
                      </div>
                    )}
                    <div className="dym-card__info">
                      <span className="dym-card__meta">
                        <StatusBadge status={app.status} />
                        {app.appliedAt && <span>지원일 {app.appliedAt}</span>}
                      </span>
                      {st !== '보관' && <span className="dym-card__meta">{app.nextStep ? `다음: ${app.nextStep}` : '다음 할 일 없음'}</span>}
                    </div>
                  </button>
                </li>
              ))}
          </Row>
        ))}
      </div>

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
