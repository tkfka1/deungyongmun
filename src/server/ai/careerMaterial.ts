import type { CareerGraph } from '../../shared/career.js';
import { periodLabel } from '../../shared/careerDates.js';
import type { Resume } from '../../shared/resume.js';
import { recommendCareer } from '../jobs/career.js';

const MAX_SOURCE = 12000;
const normalized = (s: string) => s.normalize('NFKC').toLowerCase();

/** 현재 프로필의 기록에서 코멘트와 원문을 제외한다. 요청에 맞는 기록과 연결을 앞에 두고, 항목 사이에서만 잘라 JSON을 유지한다. */
export function careerMaterial(graph: CareerGraph, message: string, job: { title: string; description: string } | null, source?: Resume): string {
  if (!graph.items.length && !source) return '';
  const records = new Map(graph.items.map((item) => [item.id, item]));
  const query = normalized(message);
  const terms = [...new Set(query.match(/[\p{L}\p{N}+#.]{2,}/gu) ?? [])].slice(0, 40);
  const priority = new Set<string>();
  for (const item of graph.items) if (query.includes(normalized(item.name))) priority.add(item.id);
  const matched = graph.items
    .map((item) => {
      const value = normalized(`${item.name} ${item.detail}`);
      return { id: item.id, score: terms.filter((term) => value.includes(term)).length };
    })
    .filter((row) => row.score)
    .sort((a, b) => b.score - a.score);
  for (const row of matched.slice(0, 6)) priority.add(row.id);
  if (job) for (const row of recommendCareer({ ...job, experience: null }, graph)) priority.add(row.id);
  const names = new Map<string, string[]>();
  for (const { from, to, label } of graph.links) {
    const a = records.get(from),
      b = records.get(to);
    if (!a || !b) continue;
    if (!names.has(to)) names.set(to, []);
    if (!names.has(from)) names.set(from, []);
    names.get(to)!.push(`${a.name} → ${label}`);
    names.get(from)!.push(`${label} → ${b.name}`);
  }
  const direct = new Set(priority);
  for (const { from, to } of graph.links) {
    if (direct.has(from)) priority.add(to);
    if (direct.has(to)) priority.add(from);
  }
  for (const item of graph.items) if (item.kind === 'experience' || item.kind === 'education') priority.add(item.id);
  for (const item of graph.items) if (item.kind === 'projects' || item.kind === 'skills') priority.add(item.id);
  for (const item of graph.items) priority.add(item.id);
  const career: string[][] = [];
  const resume: string[][] = [];
  const maxCareer = source ? 9000 : MAX_SOURCE;
  let length = JSON.stringify({ career, resume }).length;
  function include(dest: string[][], entry: string[], max: number) {
    const next = length + JSON.stringify(entry).length + 1;
    if (next <= max) {
      dest.push(entry);
      length = next;
    }
  }
  for (const id of priority) {
    const item = records.get(id)!;
    const connections = names.get(id)?.slice(0, 4).join(', ') ?? '';
    const dates = item.period && periodLabel(item.period);
    include(career, [item.categoryName, item.name, dates ?? '', item.detail.slice(0, 1200), connections], maxCareer);
  }
  if (source) {
    for (const section of source.sections)
      for (const entry of section.entries) {
        include(resume, [entry.title, entry.subtitle ?? '', entry.period ?? '', entry.text?.text ?? '', ...entry.bullets.map((b) => b.text)], MAX_SOURCE);
      }
  }
  return JSON.stringify({ career, resume });
}
