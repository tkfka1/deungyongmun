import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { renderResumeHtml } from '../shared/render.js';
import { collectItems, validateResume, type Resume } from '../shared/resume.js';
import { authMiddleware, loginRoutes } from './auth.js';
import type { AiService } from './ai/types.js';
import type { Config } from './config.js';
import type { AppContext, FeatureModule, PublishEvent } from './context.js';
import type { Store } from './db.js';
import { aiModule } from './ai/routes.js';
import { jobsModule } from './jobs/index.js';
import { mockInterviewModule } from './mockInterviews.js';
import { preparationModule } from './preparation/index.js';
import { reviewModule } from './preparation/review.js';
import { archiveModule } from './preparation/archive.js';
import { careerModule } from './career/index.js';
import { onboardingModule } from './onboarding/index.js';
import { profileModule } from './profile/index.js';
import { PDF_FONT_BASE, PdfUnavailableError, readFontFile, type PdfRenderer } from './pdf.js';

/** package.json이 있는 폴더. 소스(tsx)로 돌 때와 빌드본(dist)으로 돌 때 모두 찾는다. */
export function packageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg) && JSON.parse(readFileSync(pkg, 'utf8')).name === 'deungyongmun') return dir;
    dir = dirname(dir);
  }
  throw new Error('package.json을 찾지 못했습니다.');
}

export function packageVersion(): string {
  return JSON.parse(readFileSync(join(packageRoot(), 'package.json'), 'utf8')).version;
}

export function fontDir(): string {
  const require = createRequire(import.meta.url);
  return dirname(require.resolve('@fontsource/noto-sans-kr/package.json'));
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

const CSP = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export interface AppDeps {
  config: Pick<Config, 'host' | 'account' | 'dataDir'>;
  store: Store;
  pdf: Pick<PdfRenderer, 'render'>;
  ai?: AiService;
  webDir?: string;
  publish?: PublishEvent;
  /** 추가로 붙일 기능 모듈 (테스트용). 기본은 jobs, editor */
  features?: FeatureModule[];
}

export const FEATURES: FeatureModule[] = [
  aiModule,
  jobsModule,
  mockInterviewModule,
  preparationModule,
  reviewModule,
  archiveModule,
  profileModule,
  onboardingModule,
  careerModule,
];

// 같은 URL도 세션과 선택한 프로필에 따라 내용이 달라진다. JSON과 내려받는 문서 모두 캐시하지 않는다.
export const privateApiResponses: MiddlewareHandler = async (c, next) => {
  await next();
  c.header('Cache-Control', 'private, no-store');
};

function pdfFileName(name: string): string {
  const safe = name.replace(/[\\/:*?"<>|\r\n]/g, '').trim() || 'resume';
  return `${safe}_이력서.pdf`;
}

function parseSubmissionPdf(value: unknown): { filename: string; content: Buffer } | null {
  if (!value || typeof value !== 'object') return null;
  const { filename, base64 } = value as { filename?: unknown; base64?: unknown };
  if (typeof filename !== 'string' || typeof base64 !== 'string') return null;
  const name = filename.trim();
  if (name.length > 180 || !/\.pdf$/i.test(name) || /[\\/:*?"<>|\p{Cc}]/u.test(name)) return null;
  if (Buffer.from(name, 'utf8').toString('utf8') !== name) return null;
  const content = Buffer.from(base64, 'base64');
  if (content.toString('base64') !== base64 || !/^%PDF-[0-9]\.[0-9][\r\n]/.test(content.subarray(0, 10).toString('latin1'))) return null;
  if (!/%%EOF[\t\n\r ]*$/.test(content.subarray(-1024).toString('latin1'))) return null;
  return { filename: name, content };
}

function pdfAttachment(filename: string): string {
  const encoded = encodeURIComponent(filename).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="resume.pdf"; filename*=UTF-8''${encoded}`;
}

export function createApp({ config, store, pdf, ai, publish, webDir = join(packageRoot(), 'dist', 'web'), features = FEATURES }: AppDeps): Hono {
  const app = new Hono();
  const fonts = fontDir();
  // 실행 파일에는 모델 제공자가 없다. 이전 형식의 DB 마이그레이션은 계속 적용한다.
  const ctx: AppContext = {
    config,
    store,
    db: store.db,
    ai: ai ?? {
      async complete() {
        throw new Error('외부 에이전트를 연결하세요.');
      },
    },
    pdf,
    publish,
    agentMode: !ai,
  };
  for (const f of features) f.migrate(store.db);

  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'same-origin');
    c.header('Content-Security-Policy', CSP);
  });
  app.use('/api/*', privateApiResponses);
  app.use('*', authMiddleware({ bindHost: config.host, account: config.account }));

  const login = loginRoutes(config.account);
  app.get('/login', login.get);
  app.post('/login', login.limit, login.post);

  const api = new Hono();
  api.use('*', bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ error: '요청이 너무 큽니다.' }, 413) }));
  api.use('*', async (c, next) => {
    if (['POST', 'PUT', 'PATCH'].includes(c.req.method) && !c.req.header('content-type')?.startsWith('application/json')) {
      return c.json({ error: 'Content-Type은 application/json이어야 합니다.' }, 415);
    }
    return next();
  });

  if (!ai) {
    const disabled: MiddlewareHandler = async (c) => c.json({ error: '설정에서 이 프로필에 외부 에이전트를 연결하세요.' }, 410);
    api.all('/ai/*', disabled);
    for (const path of ['/jobs/import', '/jobs/:id/insights', '/jobs/:id/requirements', '/editor/import/text', '/career/organize', '/career/interview']) {
      api.post(path, disabled);
    }
  }

  api.put('/account/password', login.limit, login.changePassword);

  api.get('/info', (c) =>
    c.json({ name: 'deungyongmun', version: packageVersion(), agentMode: !ai, host: config.host, auth: !!config.account, dataDir: config.dataDir }),
  );

  api.get('/resumes', (c) => c.json(store.listResumes()));

  api.get('/resumes/:id', (c) => {
    const r = store.getResume(c.req.param('id'));
    return r ? c.json({ ...r, hasSubmissionPdf: store.hasSubmissionPdf(r.id) }) : c.json({ error: '이력서를 찾을 수 없습니다.' }, 404);
  });

  api.put('/resumes/:id', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { title?: unknown; data?: unknown; documentType?: unknown } | null;
    if (!body || typeof body.title !== 'string' || !body.title.trim()) return c.json({ error: 'title이 필요합니다.' }, 400);
    const problem = validateResume(body.data);
    if (problem) return c.json({ error: problem }, 400);
    const type = body.documentType;
    if (type !== undefined && (typeof type !== 'string' || !store.documentTypes().includes(type))) {
      return c.json({ error: '문서 유형을 확인해 주세요.' }, 400);
    }
    const r = store.updateResume(c.req.param('id'), body.title.trim(), body.data as Resume, type as string | undefined);
    if (r) publish?.('document.updated', { id: r.id });
    return r ? c.json(r) : c.json({ error: '이력서를 찾을 수 없습니다.' }, 404);
  });

  api.get('/resumes/:id/annotations', (c) => {
    const id = c.req.param('id');
    if (!store.getResume(id)) return c.json({ error: '이력서를 찾을 수 없습니다.' }, 404);
    return c.json(store.listAnnotations(id));
  });

  api.put('/resumes/:id/annotations/:itemId', async (c) => {
    const { id, itemId } = c.req.param();
    const resume = store.getResume(id);
    if (!resume) return c.json({ error: '이력서를 찾을 수 없습니다.' }, 404);
    if (!collectItems(resume.data).has(itemId)) return c.json({ error: '이 이력서에 없는 문장입니다.' }, 400);
    const body = (await c.req.json().catch(() => null)) as { comment?: unknown } | null;
    const comment = typeof body?.comment === 'string' ? body.comment.slice(0, 2000) : '';
    return c.json(store.upsertAnnotation(id, itemId, comment));
  });

  api.delete('/resumes/:id/annotations/:itemId', (c) => {
    const { id, itemId } = c.req.param();
    store.deleteAnnotation(id, itemId);
    return c.body(null, 204);
  });

  api.get('/resumes/:id/pdf', async (c) => {
    const r = store.getResume(c.req.param('id'));
    if (!r) return c.json({ error: '이력서를 찾을 수 없습니다.' }, 404);
    try {
      const file = await pdf.render(renderResumeHtml(r.data, { fontBase: PDF_FONT_BASE }));
      const name = pdfFileName(r.documentType === store.defaultDocumentType() ? r.data.basics.name : r.title);
      return c.body(new Uint8Array(file), 200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': pdfAttachment(name),
      });
    } catch (err) {
      if (err instanceof PdfUnavailableError) return c.json({ error: err.message }, 503);
      console.error('[pdf]', err);
      return c.json({ error: 'PDF를 만들지 못했습니다.' }, 500);
    }
  });

  api.get('/resumes/:id/submission-pdf', (c) => {
    const file = store.getSubmissionPdf(c.req.param('id'));
    if (!file) return c.json({ error: '저장한 제출용 PDF가 없습니다.' }, 404);
    return c.body(file.content, 200, {
      'Content-Disposition': pdfAttachment(file.filename),
      'Content-Type': 'application/pdf',
    });
  });

  api.put('/resumes/:id/submission-pdf', async (c) => {
    const file = parseSubmissionPdf(await c.req.json().catch(() => null));
    if (!file) return c.json({ error: '올바른 PDF 파일과 파일 이름을 보내 주세요.' }, 400);
    if (!store.saveSubmissionPdf(c.req.param('id'), file.filename, file.content)) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);
    return c.body(null, 204);
  });

  api.delete('/resumes/:id/submission-pdf', (c) => {
    if (!store.deleteSubmissionPdf(c.req.param('id'))) return c.json({ error: '저장한 제출용 PDF가 없습니다.' }, 404);
    return c.body(null, 204);
  });

  for (const f of features) if (ai || f.name !== 'ai') api.route(`/${f.name}`, f.routes(ctx));

  api.all('*', (c) => c.json({ error: '없는 API입니다.' }, 404));
  app.route('/api', api);

  app.get('/fonts/*', async (c) => {
    const file = await readFontFile(fonts, decodeURIComponent(c.req.path.slice('/fonts/'.length)));
    if (!file) return c.notFound();
    return c.body(new Uint8Array(file.body), 200, { 'Content-Type': file.type, 'Cache-Control': 'public, max-age=31536000, immutable' });
  });

  // 빌드된 웹 화면. 모르는 경로는 index.html로 보낸다 (SPA).
  app.get('*', async (c) => {
    const rel = decodeURIComponent(c.req.path).replace(/^\/+/, '');
    const full = normalize(join(webDir, rel));
    if (rel && full.startsWith(webDir + sep) && extname(full)) {
      try {
        const body = await readFile(full);
        const cache = rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
        return c.body(new Uint8Array(body), 200, { 'Content-Type': MIME[extname(full)] ?? 'application/octet-stream', 'Cache-Control': cache });
      } catch {
        return c.notFound();
      }
    }
    try {
      // 화면을 새로 배포하면 바로 받도록 index.html은 매번 다시 확인하게 한다 (assets는 파일 이름에 해시가 있다).
      return c.html(await readFile(join(webDir, 'index.html'), 'utf8'), 200, { 'Cache-Control': 'no-cache' });
    } catch {
      return c.text('웹 화면이 빌드되지 않았습니다. `npm run build`를 먼저 실행하세요.', 500);
    }
  });

  return app;
}
