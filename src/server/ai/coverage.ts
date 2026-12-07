import type { Coverage } from '../../shared/coverage.js';
import { collectItems, type Resume } from '../../shared/resume.js';
import { BASE_TERMS, matchingTerms } from '../jobs/fit.js';
import type { CheckedProposal } from './proposals.js';

const BI_TOOLS = /\b(?:Power\s*BI|Tableau|Looker(?: Studio)?|Sigma)\b/giu;
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

export function reviewCoverage(coverage: Coverage[], resume: Resume, proposals: CheckedProposal[]): Coverage[] {
  const bullets = collectItems(resume);
  const seen = new Set<string>();
  return coverage.flatMap<Coverage>(({ requirement, status, evidenceIds }) => {
    const key = normalize(requirement);
    if (seen.has(key)) return [];
    seen.add(key);
    const evidence = [...new Set(evidenceIds)].flatMap((itemId) => {
      const text = bullets.get(itemId)?.text;
      return text ? [{ itemId, text }] : [];
    });
    if (!evidence.length || status === 'missing') return [{ requirement, status: 'missing', evidence: [] }];
    const source = evidence.map(({ text }) => text).join('\n');
    const requiredTools = [...requirement.matchAll(BI_TOOLS)].map((match) => normalize(match[0]));
    const namedTerms = matchingTerms(requirement, BASE_TERMS);
    const hasNamedTerms = matchingTerms(source, namedTerms);
    const missingTool = requiredTools.length > 0 && ![...source.matchAll(BI_TOOLS)].some((match) => requiredTools.includes(normalize(match[0])));
    const alternatives = /(?:\bor\b|또는|중 하나|등)/i.test(requirement);
    const incompleteTerms = namedTerms.length > 0 && (alternatives ? !hasNamedTerms.length : hasNamedTerms.length < namedTerms.length);
    if (status === 'partial' || missingTool || incompleteTerms) {
      return [{ requirement, status: 'partial', evidence }];
    }
    const safeProposal = proposals.some(
      (p) =>
        normalize(p.requirement ?? '') === key && evidence.some((e) => e.itemId === p.itemId) && !p.addsClaims && !p.newNumbers.length && !p.newTerms.length,
    );
    return [{ requirement, status: status === 'edited' && safeProposal ? 'edited' : 'cited', evidence }];
  });
}
