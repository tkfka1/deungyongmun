import type { CareerGraph, CareerRecommendation } from '../../shared/career.js';
import { BASE_TERMS, matchesCareerName, matchingTerms, type FitInput } from './fit.js';

export function recommendCareer(job: FitInput, graph: CareerGraph): CareerRecommendation[] {
  const jobText = [job.title, job.experience, job.description].filter(Boolean).join('\n');
  const terms = matchingTerms(jobText, BASE_TERMS);
  const matches = new Map<string, string[]>();
  const items = new Map(graph.items.map((item) => [item.id, item]));
  for (const item of graph.items) {
    const names = matchesCareerName(jobText, item.name) ? [item.name] : [];
    const keywords = [...new Set([...names, ...matchingTerms(`${item.name}\n${item.detail}`, terms).map((t) => t.name)])];
    if (keywords.length) matches.set(item.id, keywords);
  }

  const direct = graph.items
    .filter((item) => matches.has(item.id))
    .map((item) => ({ ...item, keywords: matches.get(item.id)!, related: null }))
    .sort((a, b) => b.keywords.length - a.keywords.length || a.name.localeCompare(b.name));
  const related: CareerRecommendation[] = [];
  const seen = new Set(matches.keys());
  for (const match of direct) {
    for (const link of graph.links) {
      const otherId = link.from === match.id ? link.to : link.to === match.id ? link.from : null;
      if (!otherId || seen.has(otherId)) continue;
      const item = items.get(otherId);
      if (!item) continue;
      seen.add(otherId);
      related.push({ ...item, keywords: match.keywords, related: { name: match.name, label: link.label } });
    }
  }
  return [...direct, ...related].slice(0, 12);
}
