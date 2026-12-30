// 공고 대시보드 + 지원 현황. /api/jobs 아래에 붙는다.
import { Hono } from 'hono';
import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { jobResume, type JobPosting } from '../../shared/job.js';
import type { Resume, ResumeRecord } from '../../shared/resume.js';
import { profileGraph } from '../career/graph.js';
import { addCareerItems } from '../career/resume.js';
import type { AppContext, FeatureModule } from '../context.js';
import { cleanCareerGraph } from '../preparation/clean.js';
import { savedProfile, starterResume } from '../onboarding/index.js';
import { emptyResume } from '../profile/importer.js';
import { CoverError, insertWithCover, registerCovers } from './covers.js';
import { registerReviewRoutes } from './reviews.js';
import { registerApplicationVersions } from './applicationVersions.js';
import { agentComparison, registerInsights } from './insights.js';
import { reviewRequirements } from './requirements.js';
import { recommendCareer } from './career.js';
import { importJob, JobImportError } from './import.js';
import { scoreFit, type FitResult } from './fit.js';
import { APPLICATION_STATUSES, JobsRepo, migrateJobs, type Application, type ApplicationStatus, type JobPatch, type InsertOutcome } from './repo.js';
import { fetchWantedListings, WantedBlockedError, type FetchLike } from './wanted.js';
import { attachCollectedPhotos, rememberWantedPhotos } from './wantedCovers.js';

export interface JobsModuleOptions {
  /** 원티드 요청에 쓸 fetch. 테스트에서 가짜로 바꾼다. */
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

const STATUSES: JobPosting['status'][] = ['new', 'saved', 'hidden'];
const LIMITS = { company: 200, title: 300, url: 2000, location: 200, experience: 200, description: 50_000, keyword: 50, note: 5000, nextStep: 500 };
const DUPLICATE_JOB = '이미 등록된 공고입니다.';

type Body = Record<string, unknown>;

async function readBody(c: { req: { json(): Promise<unknown> } }): Promise<Body | null> {
  const body = await c.req.json().catch(() => null);
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Body) : null;
}

/** 문자열이면 다듬어 돌려주고, 없으면 undefined, 형식이 틀리면 Error. */
function optText(body: Body, key: string, max: number): string | null | undefined | Error {
  const v = body[key];
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'string') return new Error(`${key}는 문자열이어야 합니다.`);
  const t = v.trim();
  if (t.length > max) return new Error(`${key}가 너무 깁니다 (최대 ${max}자).`);
  return t;
}

function safeUrl(v: string | null | undefined): string | null | Error {
  if (!v) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return new Error('url은 http(s) 주소여야 합니다.');
    return u.toString();
  } catch {
    return new Error('url 형식이 올바르지 않습니다.');
  }
}

const appliedDate = z.iso.date();

/** 인덱스 라우트(`/`, `/applications`)를 끝 슬래시 경로로도 등록한다. */
function aliasTrailingSlash(app: Hono): void {
  const extras = app.routes.filter((r) => r.path === '/' || r.path === '/applications').map((r) => ({ ...r, path: r.path === '/' ? '' : `${r.path}/` }));
  app.routes.push(...extras);
}

export function createJobsModule(opts: JobsModuleOptions = {}): FeatureModule {
  return {
    name: 'jobs',
    migrate(db: DatabaseSync) {
      migrateJobs(db);
    },
    routes(ctx: AppContext) {
      const repo = new JobsRepo(ctx.db);
      const now = opts.now ?? (() => new Date());
      const fetchFn: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init));

      const generalResume = (): ResumeRecord | null => {
        const id = repo.generalResumeId(ctx.store.defaultDocumentType());
        return id ? ctx.store.getResume(id) : null;
      };
      const attachedResume = (jobId: string) => jobResume(repo.documentsForJob(jobId), null, ctx.store.defaultDocumentType())?.id;
      const resumeForFit = (jobId: string, fallback = generalResume()): ResumeRecord | null => {
        const resumeId = repo.resumeForJob(jobId) ?? attachedResume(jobId);
        return resumeId ? (ctx.store.getResume(resumeId) ?? fallback) : fallback;
      };
      const fitOf = (job: Pick<JobPosting, 'title' | 'experience' | 'description'>, resume: { data: Resume } | null): FitResult | null =>
        resume ? scoreFit(job, resume.data, now()) : null;
      const jobDocuments = (job: JobPosting) => {
        const tailoredResumeId = repo.resumeForJob(job.id);
        const resume = resumeForFit(job.id);
        return {
          tailoredResumeId,
          documents: repo.documentsForJob(job.id).map((record) => ({ ...record, hasSubmissionPdf: ctx.store.hasSubmissionPdf(record.id) })),
          fit: resume ? { ...scoreFit(job, resume.data, now()), resumeId: resume.id } : null,
        };
      };

      let scoreStamp = '';
      function refreshScores(force = false) {
        const fallback = generalResume();
        // 대표 문서만 교체해도 연결 관계가 바뀐다. 공고의 수정 시각은 점수 캐시 갱신에 사용하지 않는다.
        const stamp = JSON.stringify([
          now().getFullYear(),
          now().getMonth(),
          ctx.store.defaultDocumentType(),
          fallback?.id,
          fallback?.updatedAt,
          repo.scoreInputs(),
        ]);
        if (!force && scoreStamp === stamp) return null;
        const jobs = repo.all();
        let hasResume = !!fallback;
        for (const job of jobs) {
          const score = fitOf(job, resumeForFit(job.id, fallback))?.score ?? null;
          if (score !== null) hasResume = true;
          if (job.fitScore !== score) repo.setScore(job.id, score);
        }
        scoreStamp = stamp;
        return hasResume ? { rescored: jobs.length, resumeId: fallback?.id ?? null } : null;
      }

      const app = new Hono();

      // ---- 지원 현황 (/:id 보다 먼저 붙인다) ----
      const apps = new Hono();

      const readAppFields = (body: Body): Partial<Omit<Application, 'id' | 'submittedVersion' | 'jobId' | 'createdAt' | 'updatedAt'>> | Error => {
        const out: Partial<Omit<Application, 'id' | 'submittedVersion' | 'jobId' | 'createdAt' | 'updatedAt'>> = {};
        for (const [key, max] of [
          ['company', LIMITS.company],
          ['title', LIMITS.title],
          ['nextStep', LIMITS.nextStep],
          ['note', LIMITS.note],
        ] as const) {
          const v = optText(body, key, max);
          if (v instanceof Error) return v;
          if (v !== undefined) out[key] = v ?? '';
        }
        if (out.company === '' || out.title === '') return new Error('회사명과 공고명은 비울 수 없습니다.');
        if (body.status !== undefined) {
          if (!APPLICATION_STATUSES.includes(body.status as ApplicationStatus)) {
            return new Error(`status는 ${APPLICATION_STATUSES.join(', ')} 중 하나여야 합니다.`);
          }
          out.status = body.status as ApplicationStatus;
        }
        const applied = optText(body, 'appliedAt', 10);
        if (applied instanceof Error) return applied;
        if (applied !== undefined) {
          if (applied && !appliedDate.safeParse(applied).success) return new Error('지원일에 올바른 날짜를 입력해 주세요(YYYY-MM-DD).');
          out.appliedAt = applied || null;
        }
        const resumeId = optText(body, 'resumeId', 100);
        if (resumeId instanceof Error) return resumeId;
        if (resumeId !== undefined) {
          if (resumeId && !ctx.store.getResume(resumeId)) return new Error('없는 이력서입니다.');
          out.resumeId = resumeId || null;
        }
        return out;
      };

      apps.get('/', (c) => c.json(repo.listApplications()));

      apps.post('/', async (c) => {
        const body = await readBody(c);
        if (!body) return c.json({ error: 'JSON 본문이 필요합니다.' }, 400);
        const fields = readAppFields(body);
        if (fields instanceof Error) return c.json({ error: fields.message }, 400);
        let jobId: string | null = null;
        let company = fields.company;
        let title = fields.title;
        if (body.jobId !== undefined && body.jobId !== null) {
          if (typeof body.jobId !== 'string') return c.json({ error: 'jobId는 문자열이어야 합니다.' }, 400);
          const job = repo.get(body.jobId);
          if (!job) return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
          const existing = repo.findApplicationByJob(job.id);
          if (existing) return c.json({ error: '이미 지원 공고에 추가했습니다.', application: existing }, 409);
          jobId = job.id;
          company ||= job.company;
          title ||= job.title;
          if (job.status === 'new') {
            repo.update(job.id, { status: 'saved' });
            ctx.publish?.('job.updated', { id: job.id });
          }
        }
        if (!company || !title) return c.json({ error: '회사명과 공고명이 필요합니다.' }, 400);
        const created = repo.createApplication({
          jobId,
          company,
          title,
          status: fields.status ?? '지원 예정',
          appliedAt: fields.appliedAt ?? null,
          nextStep: fields.nextStep ?? '',
          note: fields.note ?? '',
          resumeId: fields.resumeId ?? null,
        });
        ctx.publish?.('application.updated', { id: created.id });
        return c.json(created, 201);
      });

      apps.patch('/:id', async (c) => {
        const body = await readBody(c);
        if (!body) return c.json({ error: 'JSON 본문이 필요합니다.' }, 400);
        const fields = readAppFields(body);
        if (fields instanceof Error) return c.json({ error: fields.message }, 400);
        const updated = repo.updateApplication(c.req.param('id'), fields);
        if (updated) ctx.publish?.('application.updated', { id: updated.id });
        return updated ? c.json(updated) : c.json({ error: '지원 기록을 찾을 수 없습니다.' }, 404);
      });

      apps.delete('/:id', (c) => {
        const id = c.req.param('id');
        if (!repo.deleteApplication(id)) return c.json({ error: '지원 기록을 찾을 수 없습니다.' }, 404);
        ctx.publish?.('application.updated', { id });
        return c.body(null, 204);
      });

      registerApplicationVersions(apps, ctx, repo);
      app.route('/applications', apps);

      // ---- 공고 ----
      registerInsights(app, ctx, repo, now);
      registerCovers(app, ctx);
      registerReviewRoutes(app, ctx.store, repo, now);

      app.get('/', (c) => {
        const status = c.req.query('status') || null;
        if (status && status !== 'all' && !STATUSES.includes(status as JobPosting['status'])) {
          return c.json({ error: 'status는 new, saved, hidden, all 중 하나여야 합니다.' }, 400);
        }
        refreshScores();
        const sort = c.req.query('sort') === 'fit' ? 'fit' : 'recent';
        return c.json(repo.list({ status: status as JobPosting['status'] | 'all' | null, q: c.req.query('q')?.slice(0, 100), sort }));
      });

      app.post('/collect', async (c) => {
        const body = (await readBody(c)) ?? {};
        const keyword = typeof body.keyword === 'string' ? body.keyword.trim() : '';
        if (!keyword) return c.json({ error: '검색어(keyword)가 필요합니다.' }, 400);
        if (keyword.length > LIMITS.keyword) return c.json({ error: '검색어가 너무 깁니다.' }, 400);
        const maxPages = body.maxPages === undefined ? 1 : Number(body.maxPages);
        if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 5) return c.json({ error: 'maxPages는 1~5 사이 정수여야 합니다.' }, 400);
        const years = body.years === undefined || body.years === null ? -1 : Number(body.years);
        if (!Number.isInteger(years) || years < -1 || years > 30) return c.json({ error: 'years는 -1(전체) 또는 0~30 사이 정수여야 합니다.' }, 400);

        let result: Awaited<ReturnType<typeof fetchWantedListings>>;
        try {
          result = await fetchWantedListings({ keyword, maxPages, years, fetch: fetchFn, sleep: opts.sleep });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (!(err instanceof WantedBlockedError)) console.error('[jobs] wanted:', message);
          return c.json({ error: message, blocked: err instanceof WantedBlockedError, added: 0, skipped: 0, errors: [message] }, 502);
        }

        const resume = generalResume();
        let added = 0;
        let skipped = 0;
        rememberWantedPhotos(ctx.store, result.listings);
        const photos = new Map<string, string>();
        for (const item of result.listings) {
          const draft = { ...item, source: 'wanted', description: '' };
          const outcome = repo.insert({ ...draft, fitScore: fitOf(draft, resume)?.score ?? null });
          if (outcome.kind === 'added') {
            added++;
            if (item.titlePhoto) photos.set(item.company, outcome.job.id);
            ctx.publish?.('job.created', { id: outcome.job.id });
          } else skipped++;
        }
        await attachCollectedPhotos(ctx.store, repo, [...photos.values()], fetchFn, c.req.raw.signal);
        return c.json({ added, skipped, errors: result.errors });
      });

      app.post('/rescore', (c) => {
        const result = refreshScores(true);
        return result ? c.json(result) : c.json({ error: '비교할 이력서가 없습니다.' }, 400);
      });

      app.post('/import', async (c) => {
        const body = await readBody(c);
        if (!body) return c.json({ error: '공고 입력을 확인해 주세요.' }, 400);
        try {
          return c.json(await importJob(ctx.ai, body, c.req.raw.signal));
        } catch (err) {
          if (err instanceof JobImportError) return c.json({ error: err.message }, err.status);
          throw err;
        }
      });

      app.post('/', async (c) => {
        const body = await readBody(c);
        if (!body) return c.json({ error: 'JSON 본문이 필요합니다.' }, 400);
        const f: Record<string, string | null | undefined> = {};
        for (const key of ['company', 'title', 'url', 'location', 'experience', 'description'] as const) {
          const v = optText(body, key, LIMITS[key]);
          if (v instanceof Error) return c.json({ error: v.message }, 400);
          f[key] = v;
        }
        if (!f.company) return c.json({ error: '회사명(company)이 필요합니다.' }, 400);
        if (!f.title) return c.json({ error: '공고명(title)이 필요합니다.' }, 400);
        if (!f.description) return c.json({ error: '공고 본문(description)이 필요합니다.' }, 400);
        const url = safeUrl(f.url);
        if (url instanceof Error) return c.json({ error: url.message }, 400);
        const draft = {
          source: 'manual',
          sourceId: null,
          url,
          company: f.company,
          title: f.title,
          location: f.location || null,
          experience: f.experience || null,
          description: f.description,
        };
        let outcome: InsertOutcome;
        try {
          outcome = await insertWithCover(ctx.db, repo, { ...draft, fitScore: fitOf(draft, generalResume())?.score ?? null }, body.cover);
        } catch (error) {
          if (error instanceof CoverError) return c.json({ error: error.message }, error.status);
          throw error;
        }
        if (outcome.kind === 'duplicate') return c.json({ error: DUPLICATE_JOB, job: outcome.existing }, 409);
        ctx.publish?.('job.created', { id: outcome.job.id });
        return c.json(outcome.job, 201);
      });

      app.get('/resume-target/:resumeId', (c) => {
        const jobId = repo.jobTargetForDocument(c.req.param('resumeId'), c.req.query('jobId'));
        return c.json(jobId ? repo.get(jobId) : null);
      });

      app.get('/:id/documents', (c) => {
        const job = repo.get(c.req.param('id'));
        return job ? c.json(jobDocuments(job)) : c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
      });

      app.put('/:id/documents/:documentId', async (c) => {
        const { id: jobId, documentId } = c.req.param();
        const body = await readBody(c);
        if (!body || (body.primary !== undefined && typeof body.primary !== 'boolean')) {
          return c.json({ error: '연결할 문서를 확인해 주세요.' }, 400);
        }
        const job = repo.get(jobId);
        if (!job) return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
        if (!ctx.store.getResume(documentId)) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);
        let changed: boolean;
        if (body.primary === true) {
          const outcome = repo.setPrimaryDocument(jobId, documentId);
          if (outcome === 'conflict') return c.json({ error: '이 문서는 이미 다른 공고의 대표 이력서로 연결되어 있습니다.' }, 409);
          changed = outcome === 'linked';
        } else {
          changed = repo.resumeForJob(jobId) !== documentId && repo.attachDocument(jobId, documentId);
        }
        const documents = jobDocuments(job);
        if (changed) {
          repo.setScore(jobId, documents.fit?.score ?? null);
          ctx.publish?.('job.updated', { id: jobId });
        }
        return c.json(documents);
      });

      app.delete('/:id/documents/:documentId', (c) => {
        const { id: jobId, documentId } = c.req.param();
        const job = repo.get(jobId);
        if (!job) return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
        const changed = repo.detachDocument(jobId, documentId);
        const documents = jobDocuments(job);
        if (changed) {
          repo.setScore(jobId, documents.fit?.score ?? null);
          ctx.publish?.('job.updated', { id: jobId });
        }
        return c.json(documents);
      });

      app.on(['GET', 'POST'], '/:id/requirements', async (c) => {
        const job = repo.get(c.req.param('id'));
        if (!job) return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
        const analysis = c.req.method === 'POST' ? { ai: ctx.ai, signal: c.req.raw.signal } : undefined;
        const date = now();
        const comparison =
          !analysis && ctx.db.prepare("SELECT 1 FROM job_insights WHERE job_id=? AND json_extract(analysis,'$.source')='agent'").get(job.id)
            ? agentComparison(ctx.store, repo, job, date)
            : null;
        const review = await reviewRequirements(
          job,
          resumeForFit(job.id),
          cleanCareerGraph(profileGraph(ctx.store.path)),
          date,
          analysis,
          comparison?.saved ? comparison.lines : undefined,
        );
        if (analysis) {
          const current = repo.get(job.id);
          if (!current || current.description !== job.description || current.experience !== job.experience) {
            return c.json({ error: '공고가 바뀌었습니다. 다시 열어 주세요.' }, 409);
          }
        }
        return c.json(review);
      });

      app.get('/:id/career-recommendations', (c) => {
        const job = repo.get(c.req.param('id'));
        if (!job) return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
        return c.json(recommendCareer(job, cleanCareerGraph(profileGraph(ctx.store.path))));
      });

      app.post('/:id/resume', async (c) => {
        const jobId = c.req.param('id');
        const { db, store } = ctx;
        const body = await readBody(c);
        const ids = body?.careerIds ?? [];
        if (!Array.isArray(ids) || ids.length > 12 || ids.some((id) => typeof id !== 'string')) {
          return c.json({ error: '선택한 경력 항목을 확인해 주세요.' }, 400);
        }
        const selected = new Set(ids);
        const items = selected.size ? profileGraph(store.path).items.filter((item) => selected.has(item.id)) : [];
        if (items.length !== selected.size) return c.json({ error: '경력 기록이 바뀌었습니다. 공고를 다시 열어 주세요.' }, 409);
        const revisions = body?.careerDrafts ?? [];
        if (
          !Array.isArray(revisions) ||
          revisions.length > 12 ||
          revisions.some(
            (entry) => !entry || typeof entry.id !== 'string' || !selected.has(entry.id) || typeof entry.detail !== 'string' || entry.detail.length > 5000,
          )
        ) {
          return c.json({ error: '이력서에 넣을 문장을 확인해 주세요.' }, 400);
        }
        const details = new Map<string, string>(revisions.map(({ id, detail }) => [id, detail]));
        const reviewedItems = items.map((item) => {
          const detail = details.get(item.id);
          return detail === undefined ? item : { ...item, detail };
        });
        db.exec('BEGIN IMMEDIATE');
        try {
          const job = repo.get(jobId);
          const existing = job ? repo.resumeForJob(jobId) : null;
          if (!job) {
            db.exec('COMMIT');
            return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
          }
          if (existing) {
            const resume = items.length ? store.getResume(existing) : null;
            let changed = false;
            if (resume) {
              const updated = addCareerItems(resume.data, reviewedItems);
              if (JSON.stringify(updated) !== JSON.stringify(resume.data)) {
                changed = !!store.updateResume(existing, resume.title, updated);
                if (changed) repo.setScore(jobId, scoreFit(job, updated, now()).score);
              }
            }
            db.exec('COMMIT');
            if (changed) ctx.publish?.('document.updated', { id: existing });
            return c.json({ resumeId: existing });
          }

          const linked = !items.length && attachedResume(jobId);
          if (linked) {
            db.exec('COMMIT');
            return c.json({ resumeId: linked });
          }
          const base = generalResume()?.data;
          const profile = base ? null : savedProfile(db);
          const data = base ?? (profile ? starterResume(profile) : emptyResume());
          const title = `${job.company.slice(0, 80)} · ${job.title.slice(0, 110)} 이력서`;
          const graph = body?.careerIds === undefined ? cleanCareerGraph(profileGraph(store.path)) : null;
          const records = graph ? recommendCareer(job, graph).flatMap(({ id }) => graph.items.filter((item) => item.id === id)) : reviewedItems;
          const resume = store.createResume(title, records.length ? addCareerItems(data, records) : data);
          repo.linkResume(jobId, resume.id);
          repo.setScore(jobId, scoreFit(job, resume.data, now()).score);
          db.exec('COMMIT');
          ctx.publish?.('document.created', { id: resume.id });
          return c.json({ resumeId: resume.id }, 201);
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      });

      app.get('/:id', (c) => {
        const job = repo.get(c.req.param('id'));
        if (!job) return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
        const documents = jobDocuments(job);
        return c.json({ ...job, ...documents, fitScore: documents.fit?.score ?? null, application: repo.findApplicationByJob(job.id) });
      });

      app.patch('/:id', async (c) => {
        const id = c.req.param('id');
        const body = await readBody(c);
        if (!body) return c.json({ error: 'JSON 본문이 필요합니다.' }, 400);
        const job = repo.get(id);
        if (!job) return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
        const patch: JobPatch = {};
        if (body.status !== undefined) {
          if (!STATUSES.includes(body.status as JobPosting['status'])) return c.json({ error: 'status는 new, saved, hidden 중 하나여야 합니다.' }, 400);
          if (body.status !== job.status) patch.status = body.status as JobPosting['status'];
        }
        for (const [key, label] of [
          ['company', '회사명'],
          ['title', '공고명'],
          ['description', '공고 본문'],
        ] as const) {
          const value = optText(body, key, LIMITS[key]);
          if (value instanceof Error) return c.json({ error: value.message }, 400);
          if (value === undefined) continue;
          if (key !== 'description' && !value) return c.json({ error: `${label}을 입력해 주세요.` }, 400);
          if (value !== job[key]) patch[key] = value ?? '';
        }
        for (const key of ['url', 'location', 'experience'] as const) {
          const value = optText(body, key, LIMITS[key]);
          if (value instanceof Error) return c.json({ error: value.message }, 400);
          if (value === undefined) continue;
          const normalized = key === 'url' ? safeUrl(value) : value || null;
          if (normalized instanceof Error) return c.json({ error: normalized.message }, 400);
          if (normalized !== job[key]) patch[key] = normalized;
        }
        const edited = { ...job, ...patch };
        if (patch.company !== undefined || patch.title !== undefined || patch.url !== undefined) {
          const duplicate = repo.findDuplicate(edited, id);
          if (duplicate) return c.json({ error: DUPLICATE_JOB, job: duplicate }, 409);
        }
        if (patch.description !== undefined || patch.title !== undefined || patch.experience !== undefined) {
          patch.fitScore = fitOf(edited, resumeForFit(id))?.score ?? null;
        }
        const updated = repo.update(id, patch);
        if (updated && Object.keys(patch).length) ctx.publish?.('job.updated', { id });
        return c.json(updated);
      });

      app.delete('/:id', (c) => {
        const id = c.req.param('id');
        if (!repo.delete(id)) return c.json({ error: '공고를 찾을 수 없습니다.' }, 404);
        ctx.publish?.('job.deleted', { id });
        return c.body(null, 204);
      });

      // route('/jobs')가 `GET /`를 `/jobs`로 합치면서 끝 슬래시를 버린다.
      // `/api/jobs/`처럼 슬래시가 붙은 요청도 같은 핸들러로 받는다.
      aliasTrailingSlash(app);
      return app;
    },
  };
}

export const jobsModule: FeatureModule = createJobsModule();
