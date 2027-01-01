import { useContext, useEffect, useRef, useState } from 'react';
import { interviewKinds, type MockInterview, type NewMockInterview } from '../../shared/mockInterview';
import { AgentProfile } from '../AgentRequest';
import { request } from '../api';
import { errorMessage, type ApplicationSummary, type JobListItem } from '../jobs/api';
import { FormDialog } from '../ui/FormDialog';
import { go } from '../ui/route';

type Target = { id: string; company: string; title: string };
type Seed = Partial<NewMockInterview>;

export function InterviewForm({ initial, close, replace = false }: { initial: Seed; close: () => void; replace?: boolean }) {
  const { id } = useContext(AgentProfile);
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  const [error, setError] = useState('');
  const [targets, setTargets] = useState<{ jobs: Target[]; applications: Target[] }>();
  const [target, setTarget] = useState(initial.applicationId ? 'a' + initial.applicationId : initial.jobId ? 'j' + initial.jobId : '');
  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    const init = { headers: { 'X-Dym-Profile': id }, signal: controller.signal };
    void Promise.all([request<JobListItem[]>('/api/jobs?status=all', init), request<ApplicationSummary[]>('/api/jobs/applications', init)])
      .then(([jobs, applications]) => {
        if (!controller.signal.aborted) setTargets({ jobs, applications });
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(errorMessage(err));
      });
    return () => {
      active.current = false;
      controller.abort();
    };
  }, [id]);
  const missing = targets && target && !(target.startsWith('a') ? targets.applications : targets.jobs).some((t) => t.id === target.slice(1));
  async function start(form: HTMLFormElement) {
    if (busy || missing || (!targets && target)) return;
    const fields = new FormData(form);
    const body: NewMockInterview = {
      kind: fields.get('kind') as NewMockInterview['kind'],
      questionCount: Number(fields.get('count')),
      focus: String(fields.get('focus') ?? '').trim(),
      ...(target.startsWith('j') ? { jobId: target.slice(1) } : target.startsWith('a') ? { applicationId: target.slice(1) } : {}),
    };
    setBusy(true);
    setError('');
    try {
      const created = await request<MockInterview>('/api/mock-interviews', { method: 'POST', headers: { 'X-Dym-Profile': id }, body: JSON.stringify(body) });
      if (active.current) go('interviews', created.id, { replace });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }
  return (
    <FormDialog
      open
      title="새 모의면접"
      submitLabel="면접 준비하기"
      onClose={close}
      busy={busy || !!missing || (!targets && !!target)}
      error={error || (missing ? '연결된 공고나 지원 기록이 없어졌습니다. 다른 대상을 선택해 주세요.' : null)}
      onSubmit={(event) => void start(event.currentTarget)}
    >
      <div className="hk-stack">
        <label className="hk-field">
          <span className="hk-label">면접 대상</span>
          <span className="hk-select">
            <select value={target} onChange={(e) => setTarget(e.target.value)} disabled={!targets && !error}>
              <option value="">공고 없이 연습</option>
              {target && (!targets || missing) && <option value={target}>{missing ? '삭제된 기록' : '불러오는 중'}</option>}
              {targets && targets.applications.length > 0 && (
                <optgroup label="지원 공고">
                  {targets.applications.map((t) => (
                    <option key={t.id} value={'a' + t.id}>
                      {t.company} · {t.title}
                    </option>
                  ))}
                </optgroup>
              )}
              {targets && targets.jobs.length > 0 && (
                <optgroup label="공고">
                  {targets.jobs.map((t) => (
                    <option key={t.id} value={'j' + t.id}>
                      {t.company} · {t.title}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </span>
        </label>
        <div className="dym-interview-options">
          <label className="hk-field">
            <span className="hk-label">면접 유형</span>
            <span className="hk-select">
              <select name="kind" defaultValue={initial.kind ?? '직무'}>
                {interviewKinds.map((kind) => (
                  <option key={kind}>{kind}</option>
                ))}
              </select>
            </span>
          </label>
          <label className="hk-field">
            <span className="hk-label">질문 수</span>
            <span className="hk-select">
              <select name="count" defaultValue={initial.questionCount ?? 5}>
                {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n}개
                  </option>
                ))}
              </select>
            </span>
          </label>
        </div>
        <label className="hk-field">
          <span className="hk-label">
            연습할 내용 <span className="hk-text-muted">(선택)</span>
          </span>
          <textarea
            name="focus"
            className="hk-textarea"
            rows={3}
            defaultValue={initial.focus}
            maxLength={500}
            placeholder="장애 원인을 어떻게 좁혔는지 꼬리 질문을 해 주세요."
          />
        </label>
      </div>
    </FormDialog>
  );
}
