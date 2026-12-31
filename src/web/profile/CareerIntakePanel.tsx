import { useEffect, useRef, useState } from 'react';
import type { CareerGraph } from '../../shared/career.js';
import type { CareerIntake, IntakeTopic } from '../../shared/careerIntake.js';
import { AgentDialog, AgentRequest } from '../AgentRequest';
import { api, request } from '../api';
import { findJobsTask } from '../jobs/muse';
import { careerMemoTask, interviewTask, latestMuseGrant } from '../muse';
import { FormDialog } from '../ui/FormDialog';
import { Icon } from '../ui/Icon';
import { href } from '../ui/route';

type Fields = Pick<CareerIntake, 'role' | 'location' | 'level' | 'skipped'>;
type Draft = Fields & { revision: string };

interface Props {
  profileId: string;
  graph: CareerGraph;
  onRecord: (category: string, id?: string) => void;
  onMuseSetup: () => void;
  onRefresh: () => Promise<void>;
}

const preferences = { role: '희망 직무', location: '희망 근무지', level: '신입·경력' };
const levels = { entry: '신입', experienced: '경력', '': '' };
const path = '/api/career/intake';

export function CareerIntakePanel({ profileId, graph, onRecord, onMuseSetup, onRefresh }: Props) {
  const [intake, setIntake] = useState<CareerIntake>();
  const [draft, setDraft] = useState<Draft>();
  const [muse, setMuse] = useState<'read' | 'write' | 'none' | 'error'>();
  const [prompt, setPrompt] = useState<'career' | 'jobs'>();
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const next = intake?.next;
  const conditions = intake && [intake.role, intake.location, levels[intake.level]].filter(Boolean).join(' · ');
  const questionAboutJob = next && next.topic in preferences;
  const record = next?.itemId ? graph.items.find((item) => item.id === next.itemId) : undefined;
  const question = record ? `「${record.name}」에서 어떤 일을 맡았고 무엇이 달라졌나요?` : next?.question;
  const started = Boolean(conditions || graph.items.length || intake?.skipped.length);
  const label = started ? 'Muse로 이어가기' : 'Muse로 시작하기';
  const category = (topic: IntakeTopic) => graph.categories.find((item) => item.id === topic)?.name;

  // 탭으로 돌아오거나 기록을 편집한 뒤 새 그래프에 맞춰 다음 질문을 다시 읽는다.
  // biome-ignore lint/correctness/useExhaustiveDependencies: graph changes whenever the portfolio is saved or refreshed.
  useEffect(() => {
    const ctrl = new AbortController();
    controller.current = ctrl;
    void request<CareerIntake>(path, { headers: { 'X-Dym-Profile': profileId }, signal: ctrl.signal }).then(
      (value) => {
        if (!ctrl.signal.aborted) {
          setIntake(value);
          setLoadError('');
        }
      },
      (err: Error) => {
        if (!ctrl.signal.aborted) setLoadError(err.message);
      },
    );
    const oauth = new AbortController();
    void api.mcpOAuth(profileId, oauth.signal).then(
      ({ grants }) => {
        if (oauth.signal.aborted) return;
        const grant = latestMuseGrant(grants);
        setMuse(grant ? (grant.write ? 'write' : 'read') : 'none');
      },
      () => {
        if (!oauth.signal.aborted) setMuse('error');
      },
    );
    return () => {
      ctrl.abort();
      oauth.abort();
    };
  }, [profileId, graph]);

  async function save(expectedRevision: string, patch: Partial<Fields>) {
    if (saving) return;
    controller.current?.abort();
    setSaving(true);
    setError('');
    try {
      setIntake(
        await request<CareerIntake>(path, {
          method: 'PUT',
          headers: { 'X-Dym-Profile': profileId },
          body: JSON.stringify({ expectedRevision, ...patch }),
        }),
      );
      setDraft(undefined);
      setLoadError('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function edit() {
    if (!intake) return;
    const { role, location, level, skipped, revision } = intake;
    setDraft({ role, location, level, skipped, revision });
    setError('');
  }

  function saveConditions(value: Draft) {
    const { revision, ...fields } = value;
    fields.skipped = fields.skipped.filter((topic) => !(topic in preferences) || !fields[topic as keyof typeof preferences].trim());
    void save(revision, fields);
  }

  return (
    <section className="dym-intake" aria-label="경력 인터뷰">
      <div className="dym-intake__row">
        <h2 aria-live="polite">{intake ? (question ?? '희망 조건에 맞는 공고를 찾아보세요') : '경력 인터뷰'}</h2>
        <button
          type="button"
          className="hk-btn hk-btn--icon hk-btn--ghost"
          aria-label="기록 다시 읽기"
          title="기록 다시 읽기"
          disabled={saving}
          onClick={() => {
            setError('');
            void onRefresh();
          }}
        >
          <Icon name="refresh" small />
        </button>
      </div>
      {intake && (
        <>
          {conditions && (
            <button type="button" className="hk-btn hk-btn--ghost dym-intake__conditions" aria-label="희망 조건 수정" disabled={saving} onClick={edit}>
              <span>{conditions}</span> <Icon name="pencil" small />
            </button>
          )}
          <div className="hk-cluster">
            {muse === 'write' || muse === 'read' ? (
              <button type="button" className="hk-btn hk-btn--primary" onClick={() => setPrompt(next ? 'career' : 'jobs')}>
                <Icon name={next ? 'message' : 'search'} small /> {next ? label : 'Muse로 공고 찾기'}
              </button>
            ) : muse === 'none' ? (
              <button type="button" className="hk-btn" onClick={onMuseSetup}>
                Muse 연결
              </button>
            ) : muse === 'error' ? (
              <button type="button" className="hk-btn" onClick={() => void onRefresh()}>
                Muse 연결 다시 확인
              </button>
            ) : null}
            {!next && muse === 'write' && <AgentRequest label="Muse로 경력 메모 정리" task={careerMemoTask} />}
            {next && !questionAboutJob && (
              <button type="button" className="hk-btn" disabled={saving} onClick={() => onRecord(next.topic, next.itemId)}>
                {next.itemId ? '기록 보완' : `${category(next.topic)} 추가`}
              </button>
            )}
            {!next && muse !== 'write' && muse !== 'read' && (
              <a className="hk-btn" href={href('jobs')}>
                공고 보기
              </a>
            )}
            {!conditions && (
              <button type="button" className="hk-btn" disabled={saving} onClick={edit}>
                희망 조건 입력
              </button>
            )}
            {next && (
              <button
                type="button"
                className="hk-btn hk-btn--ghost"
                disabled={saving}
                onClick={() => void save(intake.revision, { skipped: [...intake.skipped, next.topic] })}
              >
                건너뛰기
              </button>
            )}
            {intake.skipped.length > 0 && (
              <button type="button" className="hk-btn hk-btn--ghost" disabled={saving} onClick={() => void save(intake.revision, { skipped: [] })}>
                건너뛴 질문 다시 보기
              </button>
            )}
          </div>
        </>
      )}
      {(error || loadError) && !draft && (
        <p className="hk-text-danger" role="alert">
          {error || loadError}
        </p>
      )}
      {prompt && (
        <AgentDialog
          title={prompt === 'jobs' ? 'Muse로 공고 찾기' : label}
          task={prompt === 'jobs' ? findJobsTask : interviewTask(muse === 'write')}
          close={() => setPrompt(undefined)}
        />
      )}
      {draft && (
        <FormDialog
          open
          title="희망 조건"
          submitLabel="저장"
          busy={saving}
          error={error}
          onClose={() => {
            setDraft(undefined);
            setError('');
          }}
          onSubmit={() => saveConditions(draft)}
        >
          {(['role', 'location'] as const).map((key) => (
            <label className="hk-field" key={key}>
              <span className="hk-label">{preferences[key]}</span>
              <input
                className="hk-input"
                type="text"
                maxLength={100}
                placeholder={key === 'role' ? '백엔드 개발자' : '서울, 경기 또는 원격'}
                value={draft[key]}
                onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
              />
            </label>
          ))}
          <label className="hk-field">
            <span className="hk-label">{preferences.level}</span>
            <span className="hk-select">
              <select value={draft.level} onChange={(event) => setDraft({ ...draft, level: event.target.value as Draft['level'] })}>
                <option value="">미정</option>
                <option value="entry">신입</option>
                <option value="experienced">경력</option>
              </select>
            </span>
          </label>
          {error && (
            <button
              type="button"
              className="hk-btn"
              onClick={() => {
                setDraft(undefined);
                setError('');
                void onRefresh();
              }}
            >
              취소하고 새로고침
            </button>
          )}
        </FormDialog>
      )}
    </section>
  );
}
