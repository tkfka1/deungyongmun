import { createHash } from 'node:crypto';
import type { Hono } from 'hono';
import { z } from 'zod';
import { careerPeriod, employmentMonths, renewal } from '../../shared/careerDates.js';
import { jobResume, type JobInsight, type JobPosting } from '../../shared/job.js';
import { isModelId } from '../ai/modelCatalog.js';
import { profileGraph } from '../career/graph.js';
import type { AppContext } from '../context.js';
import { cleanCareerItems, cleanDetail } from '../preparation/clean.js';
import { fromGeneral, pendingCredential } from '../preparation/drafts.js';
import { alternativeGroups, BASE_TERMS, matchingEvidence, matchingTerms, parseHardMinYears, resumeMonths, type Term } from './fit.js';
import { postingDeadline, postingLines, type PostingLine } from './posting.js';
import type { JobsRepo } from './repo.js';
import { AnalysisLimitError, classifyPosting } from './requirements.js';

type Match = Pick<JobInsight, 'score' | 'level' | 'matched' | 'missing' | 'summary'>;
type Analysis = Match & Pick<JobInsight, 'source' | 'providerId' | 'model' | 'reportedModel' | 'analyzedAt'>;
type Linked = { jobId: string; id: string; title: string; documentType: string; isPrimary: number; pdf: number };
const selection = z.strictObject({ providerId: z.string().regex(/^[a-zA-Z0-9_-]{1,60}$/), model: z.string().refine(isModelId).optional() });
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// 직무 이름이나 범용 동사는 구체적인 업무·기술의 근거가 아니다.
const ignored = new Set(['운영', '고객', '추천', '기획', '데브옵스', 'devops']);
const terms = BASE_TERMS.filter((t) => !ignored.has(t.name));
const weight = { required: 4, responsibility: 3, other: 2, preferred: 1 };

// 점수와 별개로, 공고에 실제 연결된 문서만 나열한다. 제출용 PDF 본문은 읽지 않는다.
function linkedDocuments(ctx: AppContext) {
  const rows = ctx.db
    .prepare(`
    WITH linked AS (
      SELECT job_id,resume_id FROM job_resumes UNION SELECT job_id,resume_id FROM job_documents
    )
    SELECT l.job_id AS jobId,r.id,r.title,r.document_type AS documentType,
      p.resume_id IS NOT NULL AS isPrimary, s.resume_id IS NOT NULL AS pdf
    FROM linked l JOIN resumes r ON r.id=l.resume_id
    LEFT JOIN job_resumes p ON p.job_id=l.job_id AND p.resume_id=r.id
    LEFT JOIN submission_pdfs s ON s.resume_id=r.id
    ORDER BY r.updated_at DESC,r.id`)
    .all() as unknown as Linked[];
  const groups = new Map<string, Linked[]>();
  for (const row of rows) {
    const group = groups.get(row.jobId) ?? [];
    group.push(row);
    groups.set(row.jobId, group);
  }
  const defaultType = ctx.store.defaultDocumentType();
  return (jobId: string) => {
    const docs = groups.get(jobId) ?? [];
    const resume = jobResume(docs, docs.find((d) => d.isPrimary)?.id ?? null, defaultType);
    return { jobId, documentCount: docs.length, resumeId: resume?.id ?? null, resumeTitle: resume?.title ?? null, hasSubmissionPdf: Boolean(resume?.pdf) };
  };
}

// 전체 공고를 비교할 때도 경력 그래프는 한 번만 읽는다. 개인 메모는 제외하고 인턴 기간은 연차에 합산하지 않는다.
function portfolio(ctx: Pick<AppContext, 'store'>, repo: JobsRepo, now: Date) {
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  // 그래프가 비었을 때만 일반 이력서를 쓴다. 맞춤 문서는 자신의 일치도에 영향을 주지 않는다.
  const graph = profileGraph(ctx.store.path);
  const id = graph.items.length ? null : repo.generalResumeId(ctx.store.defaultDocumentType());
  const general = id ? ctx.store.getResume(id)?.data : null;
  const items = cleanCareerItems(general ? fromGeneral(general) : graph.items);
  const entries = items
    .filter((item) => ['experience', 'projects', 'skills', 'certifications'].includes(item.kind))
    .filter((item) => item.kind !== 'certifications' || (!pendingCredential(item, today) && renewal(careerPeriod(item)?.end ?? '', today) !== '만료일 경과'))
    .map(({ kind, name, detail }) => ({ kind, name, detail }));
  const months = general
    ? (resumeMonths(general, now) ?? 0)
    : employmentMonths(
        items.filter((item) => !/인턴|\bintern(?:ship)?\b/iu.test(`${item.name} ${item.detail.split('\n')[0]}`)),
        today,
      );
  const vocabulary = [...terms];
  const names = new Set(terms.map((t) => t.name.toLowerCase()));
  for (const { kind, name } of entries) {
    if (
      !['skills', 'certifications'].includes(kind) ||
      name.length < 2 ||
      name.length > 50 ||
      ignored.has(name.toLowerCase()) ||
      names.has(name.toLowerCase()) ||
      matchingTerms(name, terms).length
    )
      continue;
    vocabulary.push({ name, kind: /[가-힣]/u.test(name) ? 'ko' : 'latin', patterns: [name] });
    names.add(name.toLowerCase());
  }
  const work = new Set<string>();
  const certs = new Set<string>();
  for (const { kind, name, detail } of entries) {
    const text = `${name} ${detail}`;
    if (kind === 'certifications') {
      for (const term of matchingTerms(text, vocabulary)) certs.add(term.name);
    } else {
      // 미경험·계획을 다른 문장의 실제 수행 내역과 구분한다.
      const evidence = text
        .split(/\n|(?<=[.!?])\s+/u)
        .filter((line) => !/미사용|도입\s*(?:예정|계획)|검토\s*중|하지\s*않|경험[이은]?\s*없|준비\s*중|미도입/u.test(line))
        .join('\n');
      for (const term of matchingEvidence(evidence, vocabulary)) work.add(term.name);
    }
  }
  const basis: JobInsight['basis'] = general ? 'resume' : 'portfolio';
  return {
    basis,
    vocabulary,
    work,
    certs,
    months,
    empty: entries.length === 0,
    fingerprint: digest([months, entries]),
    reviewFacts: () => digest([graph.items.map(({ id, categoryId, name, detail, period }) => [id, categoryId, name, detail, period]), graph.links]),
  };
}

type Portfolio = ReturnType<typeof portfolio>;
function fingerprint(job: JobPosting, p: Portfolio) {
  return digest([1, job.company, job.title, job.description, job.experience, p.fingerprint]);
}
const unknown = (summary: string): Match => ({ score: null, level: 'unknown', matched: [], missing: [], summary });

// 같은 기술은 한 번만, 공고에서 가장 중요하게 언급한 분류로 계산한다.
function compare(job: JobPosting, lines: PostingLine[], p: Portfolio): Match {
  if (p.empty) return unknown('포트폴리오에 경력이나 기술을 추가하면 공고와 비교할 수 있습니다.');
  if (!lines.length) return unknown('공고 본문에서 비교할 업무나 요건을 확인할 수 없습니다.');
  const candidates: PostingLine[] = [...lines, { kind: 'other', text: job.title }];
  if (job.experience) candidates.push({ kind: /우대|preferred/iu.test(job.experience) ? 'preferred' : 'required', text: job.experience });
  const found = matchingTerms(candidates.map((l) => l.text).join('\n'), p.vocabulary);
  const checks = new Map<string, { name: string; points: number; hit: boolean }>();
  const add = (name: string, points: number, hit: boolean) => {
    const prev = checks.get(name);
    if (!prev || prev.points < points || (prev.points === points && !hit)) checks.set(name, { name, points, hit });
  };
  let minimum = 0;
  for (const { kind, text } of candidates) {
    if (kind !== 'preferred' && !/우대|preferred|경력\s*무관/iu.test(text)) minimum = Math.max(minimum, parseHardMinYears(text) ?? 0);
    const lineTerms = matchingTerms(text, found);
    const distinct = lineTerms.filter((t) => !lineTerms.some((other) => other.name.startsWith(`${t.name} `)));
    const choices = alternativeGroups(text, distinct);
    const credential = /자격증|자격\s*보유|\bcertified\b/iu.test(text);
    const hit = (t: Term) => (credential || /^(?:CKA|CKAD|CKS|정보처리기사)$/u.test(t.name) ? p.certs.has(t.name) : p.work.has(t.name));
    for (const term of distinct) {
      const group = choices.find((g) => g.includes(term));
      if (group && group[0] !== term) continue;
      const matched = group?.find(hit) ?? term;
      const name = group && !hit(matched) ? group.map((t) => t.name).join(' 또는 ') : matched.name;
      add(credential ? `${name} 자격` : name, weight[kind], hit(matched));
    }
  }
  if (minimum) add(`경력 ${minimum}년 이상`, weight.required, p.months >= minimum * 12);
  if (!checks.size) return unknown('비교할 직무 요건이 부족합니다. 공고 본문을 확인하세요.');
  const rows = [...checks.values()].sort((a, b) => b.points - a.points);
  const matched = rows.filter((r) => r.hit).map((r) => r.name);
  const missing = rows.filter((r) => !r.hit).map((r) => r.name);
  const score = Math.round((100 * rows.reduce((n, r) => n + (r.hit ? r.points : 0), 0)) / rows.reduce((n, r) => n + r.points, 0));
  const gap = rows.some((r) => !r.hit && r.points === weight.required);
  const level = score >= 80 && !gap && matched.length >= 3 ? 'strong' : score >= 50 && matched.length && !gap ? 'possible' : 'check';
  const tenure = [Math.floor(p.months / 12) && `${Math.floor(p.months / 12)}년`, p.months % 12 && `${p.months % 12}개월`].filter(Boolean).join(' ');
  const needYears = minimum && p.months < minimum * 12;
  const strength = matched.length ? `${matched.slice(0, 2).join(' · ')} 관련 기록이 있습니다.` : '';
  if (minimum && rows.length === 1 && !tenure) return unknown('경력 기록에 근무 기간을 추가하면 공고와 비교할 수 있습니다.');
  if (minimum && rows.length === 1 && !needYears)
    return { ...unknown(`기록된 경력은 ${tenure}입니다. 공고에 직무 요건을 추가하면 일치율을 계산합니다.`), matched };
  const weak = missing.slice(0, 2).join(' · ');
  const summary = needYears
    ? `공고는 경력 ${minimum}년 이상을 요구합니다. ${!tenure ? '근무 기간을 확인하세요.' : `기록된 경력은 ${tenure}입니다.`}`
    : weak
      ? `${strength} ${weak} 관련 경험을 확인하세요.`.trim()
      : strength;
  return { score, level, matched, missing, summary };
}

type Stored = Analysis & { kinds?: PostingLine['kind'][] };

// 에이전트가 분류하는 동안 원문, 경력 또는 이전 분석이 바뀌면 결과를 덮어쓰지 않는다.
export function agentComparison(store: AppContext['store'], repo: JobsRepo, job: JobPosting, date: Date) {
  const p = portfolio({ store }, repo, date);
  const key = fingerprint(job, p);
  const row = store.db.prepare('SELECT analysis FROM job_insights WHERE job_id=? AND fingerprint=?').get(job.id, key) as { analysis: string } | undefined;
  const prior: Stored | undefined = row && JSON.parse(row.analysis);
  const original = postingLines(job.description, cleanDetail);
  const saved = prior?.source === 'agent' && prior.kinds?.length === original.length ? prior.kinds : undefined;
  const lines = saved ? original.map((line, i) => ({ ...line, kind: saved[i] })) : original;
  const revision = digest([job.id, key, row?.analysis]);
  return {
    revision,
    reviewBasis: () => digest([job.id, key, job.url, job.location, p.reviewFacts()]),
    lines,
    saved: !!saved,
    match: () => compare(job, lines, p),
    save(classification: { index: number; kind: PostingLine['kind'] }[]) {
      const next = lines.map((line) => ({ ...line }));
      for (const { index, kind } of classification) next[index].kind = kind;
      const fit = compare(job, next, p);
      if (fit.score === null) return { error: fit.summary };
      const analysis: Analysis = { source: 'agent', ...fit, analyzedAt: date.toISOString() };
      store.db
        .prepare(
          'INSERT INTO job_insights(job_id,fingerprint,analysis) VALUES (?,?,?) ON CONFLICT(job_id) DO UPDATE SET fingerprint=excluded.fingerprint,analysis=excluded.analysis',
        )
        .run(job.id, key, JSON.stringify({ ...analysis, kinds: next.map((line) => line.kind) }));
      return analysis;
    },
  };
}

export function registerInsights(app: Hono, ctx: AppContext, repo: JobsRepo, now: () => Date) {
  app.get('/insights', (c) => {
    c.header('Cache-Control', 'private, no-store');
    const jobs = repo.all();
    if (!jobs.length) return c.json([]);
    const p = portfolio(ctx, repo, now());
    const documents = linkedDocuments(ctx);
    const rows = ctx.db.prepare('SELECT job_id, fingerprint, analysis FROM job_insights').all() as { job_id: string; fingerprint: string; analysis: string }[];
    const cache = new Map(rows.map((r) => [r.job_id, r]));
    return c.json(
      jobs.map((job): JobInsight => {
        const saved = cache.get(job.id);
        const analysis: Stored | undefined = saved && saved.fingerprint === fingerprint(job, p) ? JSON.parse(saved.analysis) : undefined;
        if (analysis) delete analysis.kinds;
        // 이전 버전에서 클라우드 운영 기록을 인식하지 못한 공고만 기본 비교로 갱신한다.
        const match: Analysis =
          analysis && !(analysis.missing.includes('클라우드') && p.work.has('클라우드'))
            ? analysis
            : { source: 'local', ...compare(job, postingLines(job.description, cleanDetail), p) };
        return { ...match, basis: p.basis, deadline: postingDeadline(job.description), ...documents(job.id) };
      }),
    );
  });

  app.post('/:id/insights', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const input = selection.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: 'AI 제공자와 모델을 확인하세요.' }, 400);
    const job = repo.get(c.req.param('id'));
    if (!job) return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
    const lines = postingLines(job.description, cleanDetail);
    if (!lines.length) return c.json({ error: 'AI로 분석할 공고 본문을 추가하세요.' }, 422);
    const p = portfolio(ctx, repo, now());
    if (p.empty) return c.json({ error: '포트폴리오에 경력이나 기술을 먼저 추가하세요.' }, 422);
    // 분류로는 공고나 기록에 없는 기술을 새로 만들 수 없다.
    const local = compare(job, lines, p);
    if (local.score === null) return c.json({ error: local.summary }, 422);
    // AI에는 정리한 공고만 전달한다. 모델이 작성한 문장이나 수치를 사용하지 않는다.
    let result: Awaited<ReturnType<typeof classifyPosting>>;
    try {
      result = await classifyPosting(ctx.ai, lines.slice(0, 40), c.req.raw.signal, input.data);
    } catch (error) {
      if (!(error instanceof AnalysisLimitError)) throw error;
      return c.json({ error: '선택한 AI의 사용 한도에 도달했습니다. 다른 AI를 선택하거나 한도가 초기화된 뒤 다시 시도하세요.' }, 429);
    }
    if (!result) return c.json({ error: '공고의 업무와 요건을 구분하지 못했습니다. AI 연결과 모델을 확인하고 다시 시도하세요.' }, 502);
    const key = fingerprint(job, p);
    const fresh = repo.get(job.id);
    if (!fresh || fingerprint(fresh, portfolio(ctx, repo, now())) !== key || c.req.raw.signal.aborted)
      return c.json({ error: '공고 또는 포트폴리오가 변경됐습니다. 새로고침 후 다시 분석하세요.' }, 409);
    const fit = compare(job, [...result.lines, ...lines.slice(40)], p);
    if (fit.score === null) return c.json({ error: fit.summary }, 422);
    const analysis: Analysis = {
      source: 'ai',
      ...fit,
      providerId: result.providerId,
      model: result.model,
      reportedModel: result.reportedModel,
      analyzedAt: now().toISOString(),
    };
    ctx.db
      .prepare(
        'INSERT INTO job_insights(job_id,fingerprint,analysis) VALUES (?,?,?) ON CONFLICT(job_id) DO UPDATE SET fingerprint=excluded.fingerprint,analysis=excluded.analysis',
      )
      .run(job.id, key, JSON.stringify(analysis));
    return c.json({ ...analysis, basis: p.basis, deadline: postingDeadline(job.description), ...linkedDocuments(ctx)(job.id) });
  });
}
