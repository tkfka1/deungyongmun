import { chatTargets, type ChatTarget } from '../../shared/chatTargets.js';
import type { Resume } from '../../shared/resume.js';

/** 일부 교정과 문서 단위 교정을 구분한다. 사용자의 체크 여부는 별도로 최우선 적용한다. */
export function wholeRevision(message: string): boolean {
  const text = message.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  if (/전체(?:는|를|가)?(?:아니|말고|제외)|(?:고치|교정하|바꾸|수정하)지마|(?:문장|부분|제목|항목|문단)만/.test(text)) return false;
  const whole =
    /전체|전부|모든(?:문장|항목|내용|제목|문단)|모두|처음부터끝까지|전반적|싹|(?:문장|문서|본문|제목|항목|내용|이력서)다(?:시쓰기|고쳐|수정|다듬|바꿔)|(?:whole|entire)(?:document|resume)/.test(
      text,
    );
  return (
    whole && /교정|교열|윤문|다듬|고쳐|고치|수정|바꿔|바꾸|문체|말투|어투|표현|자연스럽|다시써|첨삭|맞춤법|퇴고|리라이팅|proofread|rewrite|polish/.test(text)
  );
}

/** 긴 문서는 응답 토큰 한도 안에 들어오도록 문장 경계에서 나눈다. 항목은 가급적 한 묶음에 둔다. */
export function revisionBatches(resume: Resume, ids: string[]): ChatTarget[][] {
  const checked = new Set(ids);
  const groups = new Map<ChatTarget['owner'], ChatTarget[]>();
  for (const target of chatTargets(resume, !ids.length).values()) {
    if (checked.size && !checked.has(target.id)) continue;
    if (!target.text.trim()) continue;
    const group = groups.get(target.owner) ?? [];
    group.push(target);
    groups.set(target.owner, group);
  }
  const batches: ChatTarget[][] = [];
  let batch: ChatTarget[] = [];
  let length = 0;
  const budget = 5200;
  const size = (t: ChatTarget) => t.id.length + t.text.length + 140;
  function flush() {
    if (batch.length) batches.push(batch);
    batch = [];
    length = 0;
  }
  for (const group of groups.values()) {
    const total = group.reduce((sum, t) => sum + size(t), 0);
    if (length + total > budget) flush();
    for (const target of group) {
      if (length + size(target) > budget) flush();
      batch.push(target);
      length += size(target);
    }
  }
  flush();
  return batches;
}

// 다른 회사나 프로젝트의 이름과 본문을 해당 항목으로 옮기는 교정을 걸러낸다.
export function borrowedText(after: string, source: string, target: ChatTarget, resume: Resume) {
  const normalize = (s: string) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s\p{P}]/gu, '');
  const proposed = normalize(after);
  const local = normalize(source);
  for (const section of resume.sections) {
    for (const other of section.entries) {
      if (other === target.owner) continue;
      const name = other.title
        .replace(/주식회사|유한회사|㈜|\(주\)/gu, '')
        .split(/[|·(]/)[0]
        .trim();
      const minName = section.kind === 'experience' ? 2 : 3;
      const terms = [name, other.text?.text ?? '', ...other.bullets.map((b) => b.text)];
      if (
        terms.some((value, i) => {
          const key = normalize(value);
          return key.length >= (i === 0 ? minName : 9) && proposed.includes(key) && !local.includes(key);
        })
      )
        return true;
    }
  }
  return false;
}
