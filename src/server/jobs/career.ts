import type { CareerGraph, CareerRecommendation, SavedCareerItem } from '../../shared/career.js';
import { BASE_TERMS, matchesCareerName, matchingTerms, type FitInput } from './fit.js';
import { postingLines } from './posting.js';

function recommendation(item: SavedCareerItem, keywords: string[], related: CareerRecommendation['related']): CareerRecommendation {
  const { id, kind, name, detail, categoryName } = item;
  return { id, kind, name, detail, categoryName, keywords, related };
}

export function recommendCareer(job: FitInput, graph: CareerGraph): CareerRecommendation[] {
  const description = postingLines(job.description)
    .map((line) => line.text)
    .join('\n');
  const jobText = [job.title, job.experience, description].filter(Boolean).join('\n');
  const terms = matchingTerms(description || jobText, BASE_TERMS);
  const matches = new Map<string, string[]>();
  const items = new Map(graph.items.map((item) => [item.id, item]));
  for (const item of graph.items) {
    const names = matchesCareerName(jobText, item.name) ? [item.name] : [];
    const keywords = [...new Set([...names, ...matchingTerms(`${item.name}\n${item.detail}`, terms).map((t) => t.name)])];
    if (keywords.length) matches.set(item.id, keywords);
  }

  const direct = graph.items
    .filter((item) => matches.has(item.id))
    .map((item) => recommendation(item, matches.get(item.id)!, null))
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
      related.push(recommendation(item, match.keywords, { name: match.name, label: link.label }));
    }
  }
  return [...direct, ...related].slice(0, 12);
}
