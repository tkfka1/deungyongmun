// 이력서 구조 편집 폼. 글자를 고쳐도 id는 그대로 둔다 (체크·메모·AI 제안이 id를 가리킨다).
import type { Basics, Entry, Resume, Section, SectionKind } from '../../shared/resume.js';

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
}

function Tools({ index, length, onMove, onRemove, label }: {
  index: number;
  length: number;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
  label: string;
}) {
  return (
    <span className="pf-tools">
      <button type="button" className="pf-icon" onClick={() => onMove(-1)} disabled={index === 0} aria-label={`${label} 위로`} title="위로">
        ↑
      </button>
      <button type="button" className="pf-icon" onClick={() => onMove(1)} disabled={index === length - 1} aria-label={`${label} 아래로`} title="아래로">
        ↓
      </button>
      <button type="button" className="pf-icon pf-danger" onClick={onRemove} aria-label={`${label} 삭제`} title="삭제">
        ×
      </button>
    </span>
  );
}

export function ResumeEditor({ data, onChange }: Props) {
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

  const confirmRemove = (what: string, hasContent: boolean) => !hasContent || window.confirm(`${what}을(를) 삭제할까요?`);

  return (
    <div className="pf-form">
      <fieldset className="pf-card">
        <legend>기본 정보</legend>
        <div className="pf-grid">
          <label>
            이름
            <input value={data.basics.name} onChange={(e) => edit((d) => void (d.basics.name = e.target.value))} />
          </label>
          <label>
            한 줄 소개
            <input value={data.basics.headline ?? ''} placeholder="예: 백엔드 개발자 · 경력 4년" onChange={(e) => setBasic('headline', e.target.value)} />
          </label>
          <label>
            이메일
            <input type="email" value={data.basics.email ?? ''} onChange={(e) => setBasic('email', e.target.value)} />
          </label>
          <label>
            전화번호
            <input value={data.basics.phone ?? ''} onChange={(e) => setBasic('phone', e.target.value)} />
          </label>
        </div>
        <div className="pf-sub">링크</div>
        {data.basics.links.map((link, i) => (
          <div className="pf-row" key={i}>
            <input
              value={link}
              placeholder="github.com/아이디"
              onChange={(e) => edit((d) => void (d.basics.links[i] = e.target.value))}
              aria-label={`링크 ${i + 1}`}
            />
            <Tools
              index={i}
              length={data.basics.links.length}
              label="링크"
              onMove={(dir) => edit((d) => move(d.basics.links, i, dir))}
              onRemove={() => edit((d) => void d.basics.links.splice(i, 1))}
            />
          </div>
        ))}
        <button type="button" className="pf-add" onClick={() => edit((d) => void d.basics.links.push(''))}>
          + 링크 추가
        </button>
      </fieldset>

      {data.sections.map((section: Section, si) => (
        <fieldset className="pf-card" key={section.id}>
          <div className="pf-head">
            <input
              className="pf-section-title"
              value={section.title}
              placeholder="섹션 제목"
              aria-label="섹션 제목"
              onChange={(e) => edit((d) => void (sectionAt(d, si).title = e.target.value))}
            />
            <select
              value={section.kind}
              aria-label="섹션 종류"
              onChange={(e) => edit((d) => void (sectionAt(d, si).kind = e.target.value as SectionKind))}
            >
              {(Object.keys(KIND_LABELS) as SectionKind[]).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABELS[k]}
                </option>
              ))}
            </select>
            <Tools
              index={si}
              length={data.sections.length}
              label="섹션"
              onMove={(dir) => edit((d) => move(d.sections, si, dir))}
              onRemove={() =>
                confirmRemove(`"${section.title || '제목 없음'}" 섹션`, section.entries.length > 0) &&
                edit((d) => void d.sections.splice(si, 1))
              }
            />
          </div>
          {section.entries.length === 0 && <p className="muted small">항목이 없는 섹션은 이력서에 나오지 않습니다.</p>}

          {section.entries.map((entry: Entry, ei) => (
            <div className="pf-entry" key={entry.id}>
              <div className="pf-head">
                <input
                  value={entry.title}
                  placeholder="회사명 / 프로젝트명 / 학교명"
                  aria-label="항목 제목"
                  className="pf-grow"
                  onChange={(e) => edit((d) => void (entryAt(d, si, ei).title = e.target.value))}
                />
                <Tools
                  index={ei}
                  length={section.entries.length}
                  label="항목"
                  onMove={(dir) => edit((d) => move(sectionAt(d, si).entries, ei, dir))}
                  onRemove={() =>
                    confirmRemove(`"${entry.title || '제목 없음'}" 항목`, entry.bullets.length > 0 || !!entry.text) &&
                    edit((d) => void sectionAt(d, si).entries.splice(ei, 1))
                  }
                />
              </div>
              <div className="pf-grid">
                <input
                  value={entry.subtitle ?? ''}
                  placeholder="직함 / 전공 / 역할"
                  aria-label="부제목"
                  onChange={(e) =>
                    edit((d) => {
                      const en = entryAt(d, si, ei);
                      if (e.target.value) en.subtitle = e.target.value;
                      else delete en.subtitle;
                    })
                  }
                />
                <input
                  value={entry.period ?? ''}
                  placeholder="기간 (예: 2022.03 – 현재)"
                  aria-label="기간"
                  onChange={(e) =>
                    edit((d) => {
                      const en = entryAt(d, si, ei);
                      if (e.target.value) en.period = e.target.value;
                      else delete en.period;
                    })
                  }
                />
              </div>

              {entry.text ? (
                <div className="pf-row">
                  <textarea
                    className="pf-para"
                    value={entry.text.text}
                    placeholder="문단 설명"
                    aria-label="문단 설명"
                    onChange={(e) => edit((d) => void (entryAt(d, si, ei).text!.text = e.target.value))}
                  />
                  <span className="pf-tools">
                    <button
                      type="button"
                      className="pf-icon pf-danger"
                      aria-label="문단 삭제"
                      title="문단 삭제"
                      onClick={() => edit((d) => void delete entryAt(d, si, ei).text)}
                    >
                      ×
                    </button>
                  </span>
                </div>
              ) : null}

              {entry.bullets.map((b, bi) => (
                <div className="pf-row" key={b.id}>
                  <span className="pf-dot">•</span>
                  <textarea
                    value={b.text}
                    rows={Math.min(6, Math.max(1, Math.ceil(b.text.length / 70)))}
                    aria-label={`문장 ${bi + 1}`}
                    onChange={(e) => edit((d) => void (entryAt(d, si, ei).bullets[bi]!.text = e.target.value))}
                  />
                  <Tools
                    index={bi}
                    length={entry.bullets.length}
                    label="문장"
                    onMove={(dir) => edit((d) => move(entryAt(d, si, ei).bullets, bi, dir))}
                    onRemove={() => edit((d) => void entryAt(d, si, ei).bullets.splice(bi, 1))}
                  />
                </div>
              ))}
              <div className="pf-actions">
                <button type="button" className="pf-add" onClick={() => edit((d) => void entryAt(d, si, ei).bullets.push({ id: newId('b'), text: '' }))}>
                  + 문장
                </button>
                {!entry.text && (
                  <button type="button" className="pf-add" onClick={() => edit((d) => void (entryAt(d, si, ei).text = { id: newId('b'), text: '' }))}>
                    + 문단 설명
                  </button>
                )}
              </div>
            </div>
          ))}
          <button
            type="button"
            className="pf-add"
            onClick={() => edit((d) => void sectionAt(d, si).entries.push({ id: newId('e'), title: '', bullets: [{ id: newId('b'), text: '' }] }))}
          >
            + 항목 추가
          </button>
        </fieldset>
      ))}

      <button
        type="button"
        className="btn pf-add-section"
        onClick={() => edit((d) => void d.sections.push({ id: newId('s'), kind: 'custom', title: '새 섹션', entries: [] }))}
      >
        + 섹션 추가
      </button>
    </div>
  );
}
