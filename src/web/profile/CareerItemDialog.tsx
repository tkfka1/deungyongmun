import { useRef, useState } from 'react';
import type { CareerGraph, CareerItemPayload, CareerKind, CareerPeriod, SavedCareerItem } from '../../shared/career.js';
import { careerPeriod } from '../../shared/careerDates.js';
import { FormDialog } from '../ui/FormDialog';
import { CareerInterview } from './CareerInterview';
import { Icon } from '../ui/Icon';

interface DialogProps {
  graph: CareerGraph;
  item?: SavedCareerItem;
  initialCategory?: string;
  onClose: () => void;
  onSave: (payload: CareerItemPayload) => Promise<void>;
}

const prompts: Record<CareerKind, string> = {
  experience: '어느 팀에서 무슨 일을 맡았나요? 담당 업무와 주요 성과를 적어 주세요.',
  projects: '어떤 문제를 해결했나요? 본인이 맡은 일과 사용 기술, 결과를 적어 주세요.',
  skills: '어떤 프로젝트에서 이 기술을 어떻게 사용했나요?',
  education: '전공, 학위, 졸업 여부 등을 적어 주세요.',
  certifications: '발급 기관과 자격 등급 등을 적어 주세요.',
  custom: '경험의 내용과 결과를 적어 주세요.',
};

const emptyPeriod: CareerPeriod = { start: '', end: '', ongoing: false };

function PeriodFields({
  kind,
  value,
  inferred,
  onChange,
}: {
  kind: CareerKind;
  value: CareerPeriod | undefined;
  inferred: CareerPeriod | undefined;
  onChange: (period: CareerPeriod | null) => void;
}) {
  const period = value ?? inferred ?? emptyPeriod;
  const certificate = kind === 'certifications';
  const ongoingLabel = kind === 'experience' ? '재직 중' : kind === 'education' ? '재학 중' : '진행 중';
  return (
    <div className="hk-stack hk-gap-2">
      <div className="dym-career-dates">
        {(['start', 'end'] as const).map((key) => (
          <div key={key} className="hk-field">
            <label htmlFor={`career-edit-${key}`} className="hk-label">
              {key === 'start' ? (certificate ? '취득일' : '시작일') : certificate ? '만료일' : '종료일'}
            </label>
            <input
              id={`career-edit-${key}`}
              className="hk-input"
              placeholder="YYYY-MM-DD"
              maxLength={10}
              aria-describedby="career-edit-dates-help"
              disabled={key === 'end' && period.ongoing}
              value={key === 'end' && period.ongoing ? '' : period[key]}
              onChange={(e) => onChange({ ...period, [key]: e.target.value.replace(/[./]/g, '-') })}
            />
          </div>
        ))}
      </div>
      <p id="career-edit-dates-help" className="hk-help">
        아는 날짜만 입력하세요. 연도(2024), 연월(2024-03), 연월일(2024-03-15) 모두 가능합니다.
      </p>
      {!value && inferred && <p className="hk-help">세부 내용에서 추정한 날짜입니다. 수정하거나 확정하면 입력한 날짜를 사용합니다.</p>}
      <div className="hk-cluster">
        {(!certificate || period.ongoing) && (
          <label className="hk-check">
            <input type="checkbox" checked={period.ongoing} onChange={(e) => onChange({ ...period, ongoing: e.target.checked })} />
            {ongoingLabel}
          </label>
        )}
        {value ? (
          <button className="hk-btn hk-btn--sm hk-btn--ghost" type="button" onClick={() => onChange(null)}>
            날짜 자동으로 읽기
          </button>
        ) : inferred ? (
          <button className="hk-btn hk-btn--sm" type="button" onClick={() => onChange(inferred)}>
            날짜 확정
          </button>
        ) : null}
      </div>
    </div>
  );
}

interface LinkRow {
  to: string;
  label: string;
  key: number;
  editing?: boolean;
}

function RecordLinks({ graph, itemId, rows, onChange }: { graph: CareerGraph; itemId?: string; rows: LinkRow[]; onChange: (rows: LinkRow[]) => void }) {
  const nextKey = useRef(-1);
  const targets = graph.items.filter((record) => record.id !== itemId);
  const incoming = graph.links.filter((link) => link.to === itemId);
  const names = new Map(targets.map(({ id, name }) => [id, name]));
  if (!targets.length) return null;

  function update(row: LinkRow, patch: Partial<LinkRow>) {
    onChange(rows.map((other) => (other === row ? { ...row, ...patch } : other)));
  }

  return (
    <section className="hk-stack hk-gap-2 dym-career-relations" aria-labelledby="career-edit-links">
      <div className="hk-cluster">
        <h3 id="career-edit-links" className="hk-label">
          연결한 기록 {rows.length}건
        </h3>
        <span className="hk-spacer" />
        <button
          type="button"
          className="hk-btn hk-btn--sm"
          disabled={rows.length >= 200}
          onClick={() => onChange([{ key: nextKey.current--, to: '', label: '', editing: true }, ...rows])}
        >
          <Icon name="plus" small /> 연결 추가
        </button>
      </div>
      {rows.length > 0 && (
        <ul className="hk-list">
          {rows.map((row) => {
            const remove = (
              <button
                key={row.key}
                type="button"
                className="hk-btn hk-btn--icon"
                aria-label={`${names.get(row.to) ?? '새'} 연결 제거`}
                onClick={() => onChange(rows.filter((other) => other !== row))}
              >
                <Icon name="x" />
              </button>
            );
            return row.editing ? (
              <li key={row.key} className="hk-stack hk-gap-2">
                <div className="hk-field">
                  <div className="hk-cluster">
                    <label htmlFor={`career-target-${row.key}`} className="hk-label">
                      연결할 기록
                    </label>
                    <span className="hk-spacer" />
                    {remove}
                  </div>
                  <div className="hk-select">
                    <select id={`career-target-${row.key}`} autoFocus required value={row.to} onChange={(e) => update(row, { to: e.target.value })}>
                      <option value="">기록 선택</option>
                      {graph.categories.map((category) => {
                        const options = targets.filter((record) => record.categoryId === category.id);
                        return options.length ? (
                          <optgroup key={category.id} label={category.name}>
                            {options.map((record) => (
                              <option key={record.id} value={record.id}>
                                {record.name}
                              </option>
                            ))}
                          </optgroup>
                        ) : null;
                      })}
                    </select>
                  </div>
                </div>
                <div className="hk-field">
                  <label htmlFor={`career-link-${row.key}`} className="hk-label">
                    관계 이름
                  </label>
                  <input
                    id={`career-link-${row.key}`}
                    className="hk-input"
                    required
                    maxLength={80}
                    placeholder="사용 기술, 수행 프로젝트"
                    value={row.label}
                    onChange={(e) => update(row, { label: e.target.value })}
                  />
                </div>
              </li>
            ) : (
              <li key={row.key} className="hk-list__item">
                <div className="hk-list__main">
                  <span className="hk-list__title">{names.get(row.to)}</span>
                  <span className="hk-list__meta">{row.label}</span>
                </div>
                <button
                  type="button"
                  className="hk-btn hk-btn--icon"
                  aria-label={`${names.get(row.to)} 연결 수정`}
                  onClick={() => update(row, { editing: true })}
                >
                  <Icon name="pencil" />
                </button>
                {remove}
              </li>
            );
          })}
        </ul>
      )}
      {incoming.length > 0 && (
        <details>
          <summary className="hk-label">이 기록을 연결한 항목 {incoming.length}건</summary>
          <p className="hk-help">아래 연결은 각 항목에서 수정할 수 있습니다.</p>
          {incoming.map(({ from, label }) => (
            <p className="hk-text-ui" key={`${from}-${label}`}>
              {names.get(from)} · {label}
            </p>
          ))}
        </details>
      )}
    </section>
  );
}

export function CareerItemDialog({ graph, item, initialCategory, onClose, onSave }: DialogProps) {
  const [interview, setInterview] = useState(false);
  const [name, setName] = useState(item?.name ?? '');
  const [categoryId, setCategory] = useState(item?.categoryId ?? initialCategory ?? graph.categories[0]!.id);
  const [comment, setComment] = useState(item?.comment ?? '');
  const [detail, setDetail] = useState(item?.detail ?? '');
  const [periodEdit, setPeriodEdit] = useState<CareerPeriod | null>();
  const [linkEdit, setLinkEdit] = useState<LinkRow[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const category = graph.categories.find((entry) => entry.id === categoryId)!;
  const period = periodEdit === undefined ? item?.period : (periodEdit ?? undefined);
  const inferred = period
    ? undefined
    : careerPeriod({ id: item?.id ?? '', kind: category.kind, categoryName: category.name, categoryId, detail, name, comment });
  const storedLinks = graph.links.filter((link) => link.from === item?.id).map(({ to, label }, key) => ({ key, to, label }));

  async function submit(form: HTMLFormElement) {
    const payload: CareerItemPayload = { name: name.trim(), categoryId, comment };
    if (detail !== item?.detail) payload.detail = detail === item?.originalDetail ? null : detail;
    if (periodEdit !== undefined) payload.period = periodEdit?.ongoing ? { ...periodEdit, end: '' } : periodEdit;
    if (
      linkEdit &&
      (linkEdit.length !== storedLinks.length || linkEdit.some(({ to, label }, i) => to !== storedLinks[i]?.to || label !== storedLinks[i]?.label))
    ) {
      payload.links = linkEdit.map(({ to, label }) => ({ to, label: label.trim() }));
    }
    setBusy(true);
    setError(null);
    try {
      await onSave(payload);
    } catch (err) {
      setError((err as Error).message);
      form.querySelector('.hk-dialog__body')?.scrollTo(0, 0);
    } finally {
      setBusy(false);
    }
  }

  if (interview) {
    return (
      <CareerInterview
        name={name}
        kind={category.kind}
        detail={detail}
        comment={comment}
        onClose={() => setInterview(false)}
        onApply={(draft) => {
          setDetail(draft.detail);
          setComment(draft.comment);
          setInterview(false);
        }}
      />
    );
  }

  return (
    <FormDialog
      open
      title={item ? '경력 기록 수정' : '경력 기록 추가'}
      submitLabel="저장"
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={(e) => void submit(e.currentTarget)}
    >
      <div className="hk-field">
        <label className="hk-label" htmlFor="career-edit-name">
          항목 이름
        </label>
        <input id="career-edit-name" className="hk-input" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="hk-field">
        <label className="hk-label" htmlFor="career-edit-kind">
          분류
        </label>
        <div className="hk-select">
          <select
            id="career-edit-kind"
            value={categoryId}
            onChange={(e) => {
              const id = e.target.value;
              setCategory(id);
              if (id === 'certifications' && period?.ongoing) setPeriodEdit({ ...period, ongoing: false });
            }}
          >
            {graph.categories.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <PeriodFields kind={category.kind} value={period} inferred={inferred} onChange={setPeriodEdit} />
      <div className="hk-field">
        <div className="hk-cluster">
          <label className="hk-label" htmlFor="career-edit-detail">
            세부 내용
          </label>
          <button className="hk-btn hk-btn--ghost hk-btn--sm" type="button" disabled={busy} onClick={() => setInterview(true)}>
            <Icon name="message" small /> 경력 인터뷰
          </button>
          {item?.originalDetail !== undefined && (
            <button
              type="button"
              className="hk-btn hk-btn--ghost hk-btn--sm"
              disabled={detail === item.originalDetail}
              onClick={() => setDetail(item.originalDetail!)}
            >
              원문으로 복원
            </button>
          )}
        </div>
        <textarea
          id="career-edit-detail"
          placeholder={prompts[category.kind]}
          className="hk-textarea"
          rows={4}
          maxLength={8000}
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
        />
      </div>
      <div className="hk-field">
        <label className="hk-label" htmlFor="career-edit-comment">
          코멘트
        </label>
        <textarea
          id="career-edit-comment"
          className="hk-textarea"
          rows={2}
          maxLength={4000}
          value={comment}
          aria-describedby="career-comment-help"
          onChange={(e) => setComment(e.target.value)}
        />
        <p className="hk-help" id="career-comment-help">
          이 코멘트는 경력 기록에만 표시됩니다.
        </p>
      </div>
      <RecordLinks graph={graph} itemId={item?.id} rows={linkEdit ?? storedLinks} onChange={setLinkEdit} />
    </FormDialog>
  );
}
