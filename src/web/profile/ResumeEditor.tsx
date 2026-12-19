// 이력서 구조 편집 폼. 글자를 고쳐도 id는 그대로 둔다 (체크·메모·AI 제안이 id를 가리킨다).
import { useId, type ReactNode } from 'react';
import type { Basics, Entry, Resume, Section, SectionKind } from '../../shared/resume.js';
import { useDialogs } from '../ui/dialogs';
import { Icon } from '../ui/Icon';

export const KIND_LABELS: Record<SectionKind, string> = {
  summary: '자기소개',
  experience: '경력',
  projects: '프로젝트',
  skills: '기술',
  education: '학력',
  certifications: '자격증',
  custom: '기타',
};

export function newId(prefix: 's' | 'e' | 'b'): string {
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
  return `${prefix}-${rand}`;
}

function move<T>(list: T[], i: number, dir: -1 | 1): void {
  const j = i + dir;
  if (j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j]!, list[i]!];
}

interface Props {
  data: Resume;
  onChange: (data: Resume) => void;
  /** 기본 정보 패널 맨 위에 넣을 필드 (이력서 이름) */
  head?: ReactNode;
}

function Tools({
  index,
  length,
  onMove,
  onRemove,
  label,
}: {
  index: number;
  length: number;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
  label: string;
}) {
  return (
    <span className="dym-tools">
      <button
        type="button"
        className="hk-btn hk-btn--icon hk-btn--sm"
        onClick={() => onMove(-1)}
        disabled={index === 0}
        aria-label={`${label} 위로 옮기기`}
        data-hk-tooltip=""
      >
        <Icon name="chevron-up" small />
      </button>
      <button
        type="button"
        className="hk-btn hk-btn--icon hk-btn--sm"
        onClick={() => onMove(1)}
        disabled={index === length - 1}
        aria-label={`${label} 아래로 옮기기`}
        data-hk-tooltip=""
      >
        <Icon name="chevron-down" small />
      </button>
      <button type="button" className="hk-btn hk-btn--icon hk-btn--sm" onClick={onRemove} aria-label={`${label} 삭제`} data-hk-tooltip="">
        <Icon name="trash" small />
      </button>
    </span>
  );
}

function Field({ id, label, optional, children }: { id: string; label: string; optional?: boolean; children: ReactNode }) {
  return (
    <div className="hk-field">
      <label className="hk-label" htmlFor={id}>
        {label} {optional && <span className="hk-label__optional">(선택)</span>}
      </label>
      {children}
    </div>
  );
}

export function ResumeEditor({ data, onChange, head }: Props) {
  const uid = useId();
  const dialogs = useDialogs();

  /** 복사본을 고쳐서 넘긴다. */
  const edit = (fn: (d: Resume) => void) => {
    const d = structuredClone(data);
    fn(d);
    onChange(d);
  };

  const setBasic = (key: Exclude<keyof Basics, 'links' | 'name'>, value: string) =>
    edit((d) => {
      if (value) d.basics[key] = value;
      else delete d.basics[key];
    });

  const sectionAt = (d: Resume, si: number) => d.sections[si]!;
  const entryAt = (d: Resume, si: number, ei: number) => d.sections[si]!.entries[ei]!;

  const confirmRemove = async (what: string, hasContent: boolean, then: () => void) => {
    if (hasContent) {
      const ok = await dialogs.confirm({
        title: `${what}을(를) 삭제할까요?`,
        body: '저장하기 전에는 이력서에 반영되지 않습니다. 저장하지 않고 나가면 되돌릴 수 있습니다.',
        action: '삭제',
        danger: true,
      });
      if (!ok) return;
    }
    then();
  };

  return (
    <>
      <section className="hk-panel" aria-labelledby={`${uid}-basics`}>
        <h2 className="hk-panel__title" id={`${uid}-basics`}>
          기본 정보
        </h2>
        {head}
        <div className="dym-two">
          <Field id={`${uid}-name`} label="이름">
            <input
              className="hk-input"
              id={`${uid}-name`}
              value={data.basics.name}
              autoComplete="name"
              onChange={(e) => edit((d) => void (d.basics.name = e.target.value))}
            />
          </Field>
          <Field id={`${uid}-headline`} label="한 줄 소개" optional>
            <input
              className="hk-input"
              id={`${uid}-headline`}
              value={data.basics.headline ?? ''}
              placeholder="예: 백엔드 개발자 · 경력 4년"
              onChange={(e) => setBasic('headline', e.target.value)}
            />
          </Field>
          <Field id={`${uid}-email`} label="이메일" optional>
            <input
              className="hk-input"
              id={`${uid}-email`}
              type="email"
              autoComplete="email"
              value={data.basics.email ?? ''}
              onChange={(e) => setBasic('email', e.target.value)}
            />
          </Field>
          <Field id={`${uid}-phone`} label="전화번호" optional>
            <input
              className="hk-input"
              id={`${uid}-phone`}
              type="tel"
              autoComplete="tel"
              value={data.basics.phone ?? ''}
              onChange={(e) => setBasic('phone', e.target.value)}
            />
          </Field>
        </div>
        <div className="hk-stack hk-gap-2">
          <h3 className="hk-label">링크</h3>
          {data.basics.links.map((link, i) => (
            <div className="dym-line" key={i}>
              <input
                className="hk-input"
                value={link}
                placeholder="github.com/아이디"
                aria-label={`링크 ${i + 1}`}
                onChange={(e) => edit((d) => void (d.basics.links[i] = e.target.value))}
              />
              <Tools
                index={i}
                length={data.basics.links.length}
                label={`링크 ${i + 1}`}
                onMove={(dir) => edit((d) => move(d.basics.links, i, dir))}
                onRemove={() => edit((d) => void d.basics.links.splice(i, 1))}
              />
            </div>
          ))}
          <div>
            <button type="button" className="hk-btn hk-btn--ghost hk-btn--sm" onClick={() => edit((d) => void d.basics.links.push(''))}>
              <Icon name="plus" small />
              링크 추가
            </button>
          </div>
        </div>
      </section>

      {data.sections.map((section: Section, si) => {
        const sid = `${uid}-${section.id}`;
        const sectionName = section.title || '제목 없는 섹션';
        return (
          <section className="hk-panel" key={section.id} aria-labelledby={`${sid}-title`}>
            <div className="hk-panel__header">
              <h2 className="hk-panel__title" id={`${sid}-title`}>
                {sectionName}
              </h2>
              <Tools
                index={si}
                length={data.sections.length}
                label={`「${sectionName}」 섹션`}
                onMove={(dir) => edit((d) => move(d.sections, si, dir))}
                onRemove={() => void confirmRemove(`「${sectionName}」 섹션`, section.entries.length > 0, () => edit((d) => void d.sections.splice(si, 1)))}
              />
            </div>
            <div className="dym-two">
              <Field id={`${sid}-name`} label="섹션 제목">
                <input
                  className="hk-input"
                  id={`${sid}-name`}
                  value={section.title}
                  onChange={(e) => edit((d) => void (sectionAt(d, si).title = e.target.value))}
                />
              </Field>
              <Field id={`${sid}-kind`} label="종류">
                <div className="hk-select">
                  <select id={`${sid}-kind`} value={section.kind} onChange={(e) => edit((d) => void (sectionAt(d, si).kind = e.target.value as SectionKind))}>
                    {(Object.keys(KIND_LABELS) as SectionKind[]).map((k) => (
                      <option key={k} value={k}>
                        {KIND_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </div>
              </Field>
            </div>
            {section.entries.length === 0 && <p className="hk-text-ui hk-text-muted">항목이 없으면 이력서에 나오지 않습니다.</p>}

            {section.entries.map((entry: Entry, ei) => {
              const eid = `${sid}-${entry.id}`;
              const entryName = entry.title || `항목 ${ei + 1}`;
              return (
                <div className="dym-entry" role="group" aria-labelledby={`${eid}-head`} key={entry.id}>
                  <div className="dym-entry__head">
                    <h3 className="hk-truncate dym-entry__name" id={`${eid}-head`}>
                      {entryName}
                    </h3>
                    <Tools
                      index={ei}
                      length={section.entries.length}
                      label={`「${entryName}」 항목`}
                      onMove={(dir) => edit((d) => move(sectionAt(d, si).entries, ei, dir))}
                      onRemove={() =>
                        void confirmRemove(
                          `「${entryName}」 항목`,
                          entry.bullets.some((b) => b.text.trim()) || !!entry.text?.text.trim() || !!entry.connections?.length,
                          () => edit((d) => void sectionAt(d, si).entries.splice(ei, 1)),
                        )
                      }
                    />
                  </div>
                  <Field id={`${eid}-title`} label="제목">
                    <input
                      className="hk-input"
                      id={`${eid}-title`}
                      value={entry.title}
                      placeholder="회사명, 프로젝트명, 학교명"
                      onChange={(e) => edit((d) => void (entryAt(d, si, ei).title = e.target.value))}
                    />
                  </Field>
                  <div className="dym-two">
                    <Field id={`${eid}-sub`} label="부제목" optional>
                      <input
                        className="hk-input"
                        id={`${eid}-sub`}
                        value={entry.subtitle ?? ''}
                        placeholder="직함, 전공, 역할"
                        onChange={(e) =>
                          edit((d) => {
                            const en = entryAt(d, si, ei);
                            if (e.target.value) en.subtitle = e.target.value;
                            else delete en.subtitle;
                          })
                        }
                      />
                    </Field>
                    <Field id={`${eid}-period`} label="기간" optional>
                      <input
                        className="hk-input"
                        id={`${eid}-period`}
                        value={entry.period ?? ''}
                        placeholder="예: 2022.03 – 현재"
                        onChange={(e) =>
                          edit((d) => {
                            const en = entryAt(d, si, ei);
                            if (e.target.value) en.period = e.target.value;
                            else delete en.period;
                          })
                        }
                      />
                    </Field>
                  </div>

                  {entry.text && (
                    <div className="hk-field">
                      <div className="dym-label-row">
                        <label className="hk-label" htmlFor={`${eid}-para`}>
                          문단 설명
                        </label>
                        <button
                          type="button"
                          className="hk-btn hk-btn--icon hk-btn--sm"
                          aria-label="문단 설명 삭제"
                          data-hk-tooltip=""
                          onClick={() => edit((d) => void delete entryAt(d, si, ei).text)}
                        >
                          <Icon name="trash" small />
                        </button>
                      </div>
                      <textarea
                        className="hk-textarea"
                        id={`${eid}-para`}
                        value={entry.text.text}
                        onChange={(e) => edit((d) => void (entryAt(d, si, ei).text!.text = e.target.value))}
                      />
                    </div>
                  )}

                  {(section.kind === 'projects' || entry.connections !== undefined) && (
                    <details className="hk-stack hk-gap-2">
                      <summary className="hk-label">프로젝트 연결도 · {entry.connections?.length ?? 0}건</summary>
                      <p className="hk-text-ui hk-text-muted">이 문서에서만 바뀝니다. 실제 구성이나 관계를 화살표 방향에 맞춰 입력하세요.</p>
                      {entry.connections?.map((link, index) => (
                        <div className="hk-stack hk-gap-2" key={`${eid}-edge-${index}`}>
                          <div className="dym-label-row">
                            <span className="hk-label">연결 {index + 1}</span>
                            <Tools
                              index={index}
                              length={entry.connections!.length}
                              label={`연결 ${index + 1}`}
                              onMove={(dir) => edit((d) => move(entryAt(d, si, ei).connections!, index, dir))}
                              onRemove={() => edit((d) => void entryAt(d, si, ei).connections!.splice(index, 1))}
                            />
                          </div>
                          {(['from', 'label', 'to'] as const).map((key) => {
                            const label = { from: '시작', label: '관계', to: '도착' }[key];
                            const id = `${eid}-edge-${index}-${key}`;
                            return (
                              <Field key={key} id={id} label={label}>
                                <input
                                  id={id}
                                  className="hk-input"
                                  required
                                  maxLength={160}
                                  value={link[key]}
                                  onChange={(e) => edit((d) => void (entryAt(d, si, ei).connections![index]![key] = e.target.value))}
                                />
                              </Field>
                            );
                          })}
                        </div>
                      ))}
                      <div>
                        <button
                          type="button"
                          className="hk-btn hk-btn--sm"
                          disabled={(entry.connections?.length ?? 0) >= 16}
                          onClick={() =>
                            edit((d) => {
                              const en = entryAt(d, si, ei);
                              (en.connections ??= []).push({ from: en.title, label: '', to: '' });
                            })
                          }
                        >
                          연결선 추가
                        </button>
                      </div>
                    </details>
                  )}
                  {entry.bullets.length > 0 && (
                    <div className="hk-stack hk-gap-2">
                      <h4 className="hk-label">문장</h4>
                      {entry.bullets.map((b, bi) => (
                        <div className="dym-line" key={b.id}>
                          <textarea
                            className="hk-textarea dym-bullet"
                            value={b.text}
                            rows={1}
                            aria-label={`문장 ${bi + 1}`}
                            onChange={(e) => edit((d) => void (entryAt(d, si, ei).bullets[bi]!.text = e.target.value))}
                          />
                          <Tools
                            index={bi}
                            length={entry.bullets.length}
                            label={`문장 ${bi + 1}`}
                            onMove={(dir) => edit((d) => move(entryAt(d, si, ei).bullets, bi, dir))}
                            onRemove={() => edit((d) => void entryAt(d, si, ei).bullets.splice(bi, 1))}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="hk-cluster">
                    <button
                      type="button"
                      className="hk-btn hk-btn--ghost hk-btn--sm"
                      onClick={() => edit((d) => void entryAt(d, si, ei).bullets.push({ id: newId('b'), text: '' }))}
                    >
                      <Icon name="plus" small />
                      문장 추가
                    </button>
                    {!entry.text && (
                      <button
                        type="button"
                        className="hk-btn hk-btn--ghost hk-btn--sm"
                        onClick={() => edit((d) => void (entryAt(d, si, ei).text = { id: newId('b'), text: '' }))}
                      >
                        <Icon name="plus" small />
                        문단 설명 추가
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            <div>
              <button
                type="button"
                className="hk-btn hk-btn--sm"
                onClick={() => edit((d) => void sectionAt(d, si).entries.push({ id: newId('e'), title: '', bullets: [{ id: newId('b'), text: '' }] }))}
              >
                <Icon name="plus" small />
                항목 추가
              </button>
            </div>
          </section>
        );
      })}

      <div>
        <button
          type="button"
          className="hk-btn"
          onClick={() => edit((d) => void d.sections.push({ id: newId('s'), kind: 'custom', title: '새 섹션', entries: [] }))}
        >
          <Icon name="plus" small />
          섹션 추가
        </button>
      </div>
    </>
  );
}
