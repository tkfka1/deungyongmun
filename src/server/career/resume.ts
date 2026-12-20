import { createHash } from 'node:crypto';
import type { CareerGraph } from '../../shared/career.js';
import { periodLabel } from '../../shared/careerDates.js';
import type { Resume } from '../../shared/resume.js';
import { cleanCareerItems } from '../preparation/clean.js';

export function addCareerItems(resume: Resume, items: CareerGraph['items']): Resume {
  const sections = structuredClone(resume.sections);
  const usedBulletIds = new Set(sections.flatMap((s) => s.entries.flatMap((e) => [...(e.text ? [e.text.id] : []), ...e.bullets.map((b) => b.id)])));
  for (const item of cleanCareerItems(items)) {
    const sectionId = `career-section-${item.categoryId}`;
    let section = sections.find((s) => s.id === sectionId || (item.categoryId === item.kind && item.kind !== 'custom' && s.kind === item.kind));
    if (!section) {
      section = { id: sectionId, kind: item.kind, title: item.categoryName, entries: [] };
      sections.push(section);
    }
    const entryId = `career-${item.id}`;
    let entry = section.entries.find((e) => e.id === entryId || e.title.trim().normalize('NFKC').toLowerCase() === item.name.normalize('NFKC').toLowerCase());
    if (!entry) {
      entry = { id: entryId, title: item.name, bullets: [] };
      section.entries.push(entry);
    }
    // 자동 추정 날짜는 본문에만 남기고, 사용자가 지정한 기간만 별도 필드에 반영한다.
    if (item.period && !entry.period) {
      const label = periodLabel(item.period);
      if (label) entry.period = label;
    }
    for (const text of item.detail
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)) {
      const hash = createHash('sha256')
        .update(item.id + ':' + text)
        .digest('hex');
      const id = `career-line-${hash}`;
      if (usedBulletIds.has(id)) continue;
      if (entry.text?.text.trim() === text || entry.bullets.some((b) => b.text.trim() === text)) continue;
      entry.bullets.push({ id, text });
      usedBulletIds.add(id);
    }
  }
  return { ...resume, sections };
}
