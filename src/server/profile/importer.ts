// 이력서 가져오기 도우미: AI 응답에서 JSON 꺼내기, 느슨한 모양을 Resume로 맞추기, id 새로 붙이기.
import { randomBytes } from 'node:crypto';
import type { Bullet, Entry, Resume, Section, SectionKind } from '../../shared/resume.js';
import { isTemplateId } from '../../shared/resume.js';

export const SECTION_KINDS: readonly SectionKind[] = ['summary', 'experience', 'projects', 'skills', 'education', 'certifications', 'custom'];

export function emptyResume(): Resume {
  return { version: 1, basics: { name: '', links: [] }, sections: [] };
}

export const IMPORT_SYSTEM_PROMPT = `당신은 이력서 텍스트를 구조화된 JSON으로 옮기는 변환기입니다.
사용자가 붙여 넣은 이력서 원문을 아래 TypeScript 타입에 정확히 맞는 JSON 객체 하나로 바꾸세요.

interface Bullet { id: string; text: string }
interface Entry {
  id: string;
  title: string;        // 회사명, 프로젝트명, 학교명, 자격증명 등
  subtitle?: string;    // 직함, 전공, 역할 등
  period?: string;      // 기간. 원문 표기 그대로 (예: "2022.03 – 현재")
  text?: Bullet;        // 문단 하나로 된 설명이 있을 때만
  bullets: Bullet[];    // 글머리표 문장들
}
type SectionKind = 'summary' | 'experience' | 'projects' | 'skills' | 'education' | 'certifications' | 'custom';
interface Section { id: string; kind: SectionKind; title: string; entries: Entry[] }
interface Basics { name: string; headline?: string; email?: string; phone?: string; links: string[] }
interface Resume { version: 1; basics: Basics; sections: Section[] }

규칙:
- 출력은 JSON 객체 하나만. 설명, 인사말, 마크다운을 붙이지 마세요.
- version은 반드시 숫자 1.
- 원문의 사실(회사명, 직함, 숫자, 기술명, 날짜)을 글자 그대로 옮기세요. 요약하거나 다듬거나 바꾸지 마세요.
- 원문에 없는 내용은 절대 지어내지 마세요. 모르는 필드는 생략하세요 (links는 빈 배열).
- 한국어는 한국어 그대로, 영어는 영어 그대로 두세요. 번역하지 마세요.
- 날짜와 기간은 원문 표기 그대로 두세요 (예: 2022.03, 2021.07 – 2021.12, 현재).
- 섹션 제목(title)은 원문의 제목을 그대로 쓰고, kind는 내용에 맞게 고르세요. 맞는 것이 없으면 'custom'.
- 자기소개/요약 문단은 kind 'summary' 섹션의 entry 하나에 text로 넣으세요 (entry.title은 빈 문자열 가능).
- 기술 스택 목록은 kind 'skills' 섹션에 넣으세요.
- id는 아무 문자열이나 넣어도 됩니다 (서버가 새로 붙입니다).`;

export function importPrompt(text: string): string {
  return `다음 이력서 원문을 규칙에 맞는 JSON으로 바꾸세요.\n\n<resume>\n${text}\n</resume>`;
}

/** 모델 응답에서 JSON 객체를 꺼낸다. ```json 울타리, 앞뒤 설명문을 견딘다. 못 찾으면 null. */
export function extractJsonObject(reply: string): unknown {
  const candidates: string[] = [];
  const fence = /```(?:json|JSON)?\s*\n?([\s\S]*?)```/g;
  for (let m = fence.exec(reply); m; m = fence.exec(reply)) candidates.push(m[1]!);
  candidates.push(reply);
  for (const text of candidates) {
    const trimmed = text.trim();
    try {
      const v = JSON.parse(trimmed);
      if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch {
      /* 아래에서 균형 맞는 {...}를 찾는다 */
    }
    const found = scanObjects(text);
    if (found !== undefined) return found;
  }
  return null;
}

/** 문자열 안의 따옴표를 고려해 균형 맞는 {...} 덩어리를 차례로 파싱해 본다. 가장 먼저 파싱되는 객체를 돌려준다. */
function scanObjects(text: string): unknown {
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            const v = JSON.parse(text.slice(start, i + 1));
            if (v && typeof v === 'object' && !Array.isArray(v)) return v;
          } catch {
            /* 다음 시작점 */
          }
          break;
        }
      }
    }
  }
  return undefined;
}

/** 이력서 안의 모든 섹션/항목/문장에 새 고유 id를 붙인다. 입력은 바꾸지 않는다. */
export function reassignIds(resume: Resume): Resume {
  const used = new Set<string>();
  const fresh = (prefix: string) => {
    let id: string;
    do id = `${prefix}-${randomBytes(5).toString('hex')}`;
    while (used.has(id));
    used.add(id);
    return id;
  };
  const bullet = (b: Bullet): Bullet => ({ ...b, id: fresh('b') });
  return {
    ...resume,
    sections: resume.sections.map((s) => ({
      ...s,
      id: fresh('s'),
      entries: s.entries.map((e) => ({
        ...e,
        id: fresh('e'),
        ...(e.text ? { text: bullet(e.text) } : {}),
        bullets: e.bullets.map(bullet),
      })),
    })),
  };
}

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const optStr = (v: unknown): string | undefined => {
  const s = str(v).trim();
  return s ? s : undefined;
};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function toBullet(v: unknown): Bullet | null {
  const text = (v && typeof v === 'object' ? str(obj(v).text) : str(v)).trim();
  return text ? { id: '', text } : null;
}

/**
 * 모양이 대략 맞는 값을 Resume로 맞춘다. 모르는 필드는 버리고, 문자열이 아니면 빈 값으로 둔다.
 * 객체가 아니거나 basics/sections가 둘 다 없으면 null.
 * id는 비워 두므로 reassignIds를 꼭 거친다.
 */
export function coerceResume(value: unknown): Resume | null {
  const root = obj(value);
  if (!('basics' in root) && !('sections' in root)) return null;
  const b = obj(root.basics);
  const sections: Section[] = arr(root.sections).map((sv) => {
    const s = obj(sv);
    const kind = SECTION_KINDS.includes(s.kind as SectionKind) ? (s.kind as SectionKind) : 'custom';
    const entries: Entry[] = arr(s.entries).map((ev) => {
      const e = obj(ev);
      const entry: Entry = { id: '', title: str(e.title).trim(), bullets: [] };
      const subtitle = optStr(e.subtitle);
      const period = optStr(e.period);
      const text = e.text === undefined || e.text === null ? null : toBullet(e.text);
      if (subtitle) entry.subtitle = subtitle;
      if (period) entry.period = period;
      if (text) entry.text = text;
      entry.bullets = arr(e.bullets)
        .map(toBullet)
        .filter((x): x is Bullet => !!x);
      return entry;
    });
    return { id: '', kind, title: str(s.title).trim(), entries };
  });
  const resume: Resume = {
    version: 1,
    basics: {
      name: str(b.name).trim(),
      links: arr(b.links)
        .map((l) => str(l).trim())
        .filter(Boolean),
    },
    sections,
  };
  for (const key of ['headline', 'email', 'phone'] as const) {
    const v = optStr(b[key]);
    if (v) resume.basics[key] = v;
  }
  if (isTemplateId(root.template)) resume.template = root.template;
  return resume;
}
