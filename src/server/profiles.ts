// 프로필: 넷플릭스처럼 「누가 쓰나요?」에서 고른다.
// 프로필마다 SQLite 파일을 따로 둔다. 「기본」 프로필은 데이터 폴더의 원래 DB를 그대로 쓴다.
// 다른 프로필은 <데이터 폴더>/profiles/<id>/deungyongmun.db. MCP 연결 설정과 프로필 목록은 기본 DB에 둔다.
// 고른 프로필은 서명한 쿠키(dym_profile)로 기억한다. PIN을 건 프로필은 PIN을 맞혀야 쿠키를 받는다.
import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bodyLimit } from 'hono/body-limit';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AiService } from './ai/types.js';
import { privateApiResponses } from './app.js';
import { authMiddleware, PROFILE_COOKIE } from './auth.js';
import { copyCareerGraph } from './career/graph.js';
import type { PublishEvent } from './context.js';
import type { Config } from './config.js';
import { Store } from './db.js';
import type { PostOptions } from 'hkaimcp';
import type { ClientMetadataDocumentOptions } from 'hkaimcp/oauth';
import type { Notifier } from 'hkaimcp/notify';
import { integrationRoutes } from './integrations.js';
import { mcpRoutes } from './mcp.js';
import { createDymNotifier, publish } from './notify.js';
import { createMcpOAuth } from './oauth.js';
import { enrollmentView, ProfileEnrollments, type ProfilePlan } from './profileEnrollment.js';
import { museSetupState, startMuseSetup } from './onboarding/index.js';
import type { PdfRenderer } from './pdf.js';

export const DEFAULT_PROFILE = 'default';
export const PROFILE_COLORS = ['crimson', 'gold', 'jade', 'azure', 'violet', 'ember'] as const;
export type ProfileColor = (typeof PROFILE_COLORS)[number];
const MAX_PROFILES = 8;

export interface ProfileView {
  id: string;
  name: string;
  color: ProfileColor;
  locked: boolean;
  main: boolean;
}

interface Row {
  id: string;
  name: string;
  color: string;
  pin_hash: string | null;
  created_at: string;
}

function migrate(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      color TEXT NOT NULL,
      pin_hash TEXT,
      created_at TEXT NOT NULL
    );
  `);
}

const hashPin = (pin: string) => {
  const salt = randomBytes(16);
  return `${salt.toString('base64url')}.${scryptSync(pin, salt, 32).toString('base64url')}`;
};

const checkPin = (pin: string, stored: string) => {
  const [salt, hash] = stored.split('.');
  if (!salt || !hash) return false;
  const got = scryptSync(pin, Buffer.from(salt, 'base64url'), 32);
  const want = Buffer.from(hash, 'base64url');
  return got.length === want.length && timingSafeEqual(got, want);
};

const validPin = (v: unknown): v is string => typeof v === 'string' && /^\d{4}$/.test(v);
const cleanName = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 20) : '');
const cleanColor = (v: unknown): ProfileColor | null => (PROFILE_COLORS.includes(v as ProfileColor) ? (v as ProfileColor) : null);

export interface HubDeps {
  config: Pick<Config, 'host' | 'account' | 'dataDir' | 'mcpOrigin'>;
  /** 기본 프로필의 저장소 (데이터 폴더의 원래 DB) */
  store: Store;
  pdf: Pick<PdfRenderer, 'render'>;
  ai?: AiService;
  /** 프로필 저장소로 만든 앱. 기능 라우트와 화면을 낸다. */
  createApp: (store: Store, publish: PublishEvent) => Hono;
  /** 테스트에서 웹훅 요청을 로컬 서버로 보낼 때 쓴다. */
  webhookPost?: PostOptions;
  /** 테스트에서 client ID metadata document를 가져오는 방법. */
  clientDocuments?: ClientMetadataDocumentOptions;
}

export class ProfileHub {
  private db: DatabaseSync;
  private notifier: Notifier;
  private purgeTimer: NodeJS.Timeout;
  private secret: Buffer;
  private stores = new Map<string, Store>();
  private apps = new Map<string, Hono>();
  private enrollments = new ProfileEnrollments();
  /** PIN 틀린 횟수. 5번 틀리면 30초 쉰다. */
  private failures = new Map<string, { count: number; until: number }>();

  constructor(private deps: HubDeps) {
    this.db = deps.store.db;
    migrate(this.db);
    this.notifier = createDymNotifier(this.db, deps.webhookPost).notifier;
    this.notifier.start();
    this.purgeTimer = setInterval(() => void Promise.resolve(this.notifier.purge()).catch(() => {}), 60 * 60_000);
    this.purgeTimer.unref();
    const saved = (this.db.prepare("SELECT value FROM app_settings WHERE key = 'profile.secret'").get() as { value: string } | undefined)?.value;
    if (saved) this.secret = Buffer.from(saved, 'base64url');
    else {
      this.secret = randomBytes(32);
      this.db.prepare("INSERT INTO app_settings (key, value) VALUES ('profile.secret', ?)").run(this.secret.toString('base64url'));
    }
    if (!this.rows().length) {
      // 처음 설정에서 넣은 이름이 있으면 그걸로 기본 프로필 이름을 정한다.
      const basics = (this.db.prepare("SELECT value FROM app_settings WHERE key = 'profile.basics'").get() as { value: string } | undefined)?.value;
      let name = '나';
      try {
        if (basics) name = cleanName(JSON.parse(basics).name) || name;
      } catch {
        /* 무시 */
      }
      this.db
        .prepare('INSERT INTO profiles (id, name, color, pin_hash, created_at) VALUES (?, ?, ?, NULL, ?)')
        .run(DEFAULT_PROFILE, name, 'crimson', new Date().toISOString());
    }
    this.stores.set(DEFAULT_PROFILE, deps.store);
  }

  private rows(): Row[] {
    return this.db.prepare("SELECT * FROM profiles ORDER BY CASE id WHEN 'default' THEN 0 ELSE 1 END, created_at").all() as unknown as Row[];
  }

  private row(id: string): Row | null {
    return (this.db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as unknown as Row | undefined) ?? null;
  }

  list(): ProfileView[] {
    return this.rows().map((r) => ({
      id: r.id,
      name: r.name,
      color: (cleanColor(r.color) ?? 'crimson') as ProfileColor,
      locked: !!r.pin_hash,
      main: r.id === DEFAULT_PROFILE,
    }));
  }

  sign(id: string) {
    return `${id}.${createHmac('sha256', this.secret).update(`profile:${id}`).digest('base64url')}`;
  }

  /** 쿠키 값 → 있는 프로필 id. 서명이 틀리거나 지운 프로필이면 null. */
  verify(cookie: string | undefined): string | null {
    if (!cookie) return null;
    const dot = cookie.lastIndexOf('.');
    if (dot < 1) return null;
    const id = cookie.slice(0, dot);
    const a = Buffer.from(cookie);
    const b = Buffer.from(this.sign(id));
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return this.row(id) ? id : null;
  }

  storeFor(id: string): Store {
    let s = this.stores.get(id);
    if (!s) {
      const dir = join(this.deps.config.dataDir, 'profiles', id);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      s = Store.open(dir);
      this.stores.set(id, s);
    }
    return s;
  }

  private publisher(id: string): PublishEvent {
    return (event, resource) => {
      publish(this.notifier, id, event, resource)
        .then(() => this.notifier.deliverDue())
        .catch((err) => console.error('[webhook] 전송 예약 실패', event, err instanceof Error ? err.name : 'Error'));
    };
  }

  appFor(id: string): Hono {
    let a = this.apps.get(id);
    if (!a) {
      a = this.deps.createApp(this.storeFor(id), this.publisher(id));
      this.apps.set(id, a);
    }
    return a;
  }

  private pinOk(id: string, pin: unknown, hash = this.row(id)?.pin_hash): { ok: true } | { ok: false; status: 403 | 429; error: string } {
    if (!hash) return { ok: true };
    const f = this.failures.get(id);
    if (f && f.until > Date.now()) return { ok: false, status: 429, error: 'PIN을 여러 번 틀렸습니다. 30초 뒤에 다시 시도해 주세요.' };
    if (validPin(pin) && checkPin(pin, hash)) {
      this.failures.delete(id);
      return { ok: true };
    }
    const count = (f && f.until <= Date.now() && f.count >= 5 ? 0 : (f?.count ?? 0)) + 1;
    this.failures.set(id, { count, until: count >= 5 ? Date.now() + 30_000 : 0 });
    return { ok: false, status: 403, error: 'PIN이 맞지 않습니다.' };
  }

  private plan(
    body: { name?: unknown; pin?: unknown; color?: unknown } | null,
    sourceId?: string,
  ): ProfilePlan | { error: string; status: 400 | 403 | 404 | 409 | 429 } {
    const name = cleanName(body?.name);
    if (!name) return { error: '프로필 이름을 입력해 주세요.', status: 400 };
    const profiles = this.rows();
    if (profiles.length >= MAX_PROFILES) return { error: `프로필은 ${MAX_PROFILES}개까지 만들 수 있습니다.`, status: 400 };
    if (profiles.some((r) => r.name === name)) return { error: '같은 이름의 프로필이 있습니다.', status: 409 };
    const id = randomUUID().replaceAll('-', '').slice(0, 16);
    if (sourceId) {
      const source = this.row(sourceId);
      if (!source) return { error: '프로필을 찾을 수 없습니다.', status: 404 };
      const check = this.pinOk(sourceId, body?.pin);
      if (!check.ok) return check;
      return { id, name, sourceId, color: cleanColor(source.color) ?? 'crimson', pinHash: source.pin_hash };
    }
    if (body?.pin !== undefined && body.pin !== null && body.pin !== '' && !validPin(body.pin)) return { error: 'PIN은 숫자 4자리입니다.', status: 400 };
    const color = cleanColor(body?.color) ?? PROFILE_COLORS[profiles.length % PROFILE_COLORS.length]!;
    return { id, name, color, pinHash: validPin(body?.pin) ? hashPin(body.pin) : null };
  }

  private snapshot(sourceId: string, dir: string) {
    const sourceStore = this.storeFor(sourceId);
    const targetPath = join(dir, 'deungyongmun.db');
    sourceStore.db.prepare('VACUUM INTO ?').run(targetPath);
    const snapshot = new DatabaseSync(targetPath);
    try {
      // 검토 이력은 복사하되 대기 중인 요청까지 새 프로필에서 다시 처리하지 않는다.
      if (snapshot.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='job_reviews'").get()) {
        snapshot.exec('UPDATE job_reviews SET question=NULL, requested_at=NULL, revision=lower(hex(randomblob(16)))');
      }
      if (snapshot.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mock_interviews'").get()) {
        snapshot.exec('DELETE FROM mock_interviews WHERE completed_at IS NULL');
      }
      // 기본 DB에는 모든 프로필의 연결 정보가 있다. hkaimcp 표와 이전 버전의 표를 모두 제외한다.
      snapshot.exec(`
            PRAGMA secure_delete = ON;
            DROP TABLE IF EXISTS notify_deliveries;
            DROP TABLE IF EXISTS notify_events;
            DROP TABLE IF EXISTS notify_grok_pending;
            DROP TABLE IF EXISTS notify_read_positions;
            DROP TABLE IF EXISTS notify_readers;
            DROP TABLE IF EXISTS notify_targets;
            DROP TABLE IF EXISTS oauth_grants;
            DROP TABLE IF EXISTS oauth_pending;
            DROP TABLE IF EXISTS oauth_clients;
            DROP TABLE IF EXISTS webhook_grok_setups;
            DROP TABLE IF EXISTS webhook_deliveries;
            DROP TABLE IF EXISTS webhook_targets;
            DROP TABLE IF EXISTS mcp_polls;
            DROP TABLE IF EXISTS mcp_connections;
            DROP TABLE IF EXISTS mcp_keys;
            DROP TABLE IF EXISTS mcp_oauth_refresh_seen;
            DROP TABLE IF EXISTS mcp_oauth_grants;
            DROP TABLE IF EXISTS mcp_oauth_codes;
            DROP TABLE IF EXISTS mcp_oauth_approvals;
            DROP TABLE IF EXISTS mcp_oauth_clients;
            DROP TABLE IF EXISTS profiles;
            DROP TABLE IF EXISTS ai_providers;
            CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            DELETE FROM app_settings WHERE key NOT IN ('onboarding.done', 'profile.basics', 'career.intake');
          `);
    } finally {
      snapshot.close();
    }
    copyCareerGraph(sourceStore.path, targetPath);
  }

  // OAuth 코드 교환 중에 호출된다. 복사 준비는 VACUUM INTO 때문에 트랜잭션 전에 한다.
  private createProfile({ id, name, sourceId, color, pinHash }: ProfilePlan, saveGrant?: () => void) {
    if (sourceId && this.row(sourceId)?.pin_hash !== pinHash) throw new Error('원본 프로필이 바뀌었습니다.');
    const dir = join(this.deps.config.dataDir, 'profiles', id);
    mkdirSync(join(this.deps.config.dataDir, 'profiles'), { recursive: true, mode: 0o700 });
    mkdirSync(dir, { mode: 0o700 });
    let store: Store | undefined;
    try {
      if (sourceId) this.snapshot(sourceId, dir);
      else {
        store = Store.open(dir);
        if (saveGrant) startMuseSetup(store.db);
      }
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const profiles = this.rows();
        if (profiles.length >= MAX_PROFILES || profiles.some((r) => r.name === name)) throw new Error('등록할 수 없는 프로필입니다.');
        this.db
          .prepare('INSERT INTO profiles (id, name, color, pin_hash, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(id, name, color, pinHash, new Date().toISOString());
        saveGrant?.();
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    } catch (err) {
      store?.close();
      rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    if (store) this.stores.set(id, store);
  }

  close() {
    this.enrollments.clear();
    this.notifier.stop();
    clearInterval(this.purgeTimer);
    for (const [id, s] of this.stores) if (id !== DEFAULT_PROFILE) s.close();
  }

  /** 프로필 API와, 고른 프로필의 앱으로 요청을 넘기는 최상위 앱 */
  root(): Hono {
    const app = new Hono();
    const { config } = this.deps;
    const pending = () => this.enrollments.pending().filter((plan) => !plan.sourceId || this.row(plan.sourceId)?.pin_hash === plan.pinHash);
    const oauth =
      config.mcpOrigin && config.account
        ? createMcpOAuth(
            this.db,
            config.mcpOrigin,
            {
              // 서명용 비밀값은 기본 DB에 유지된다. 이름 변경과 재시작 후에도 주소가 같다.
              path: (id) => '/mcp/p/' + createHmac('sha256', this.secret).update(`mcp-address:${id}`).digest('hex').slice(0, 32),
              existing: () => this.list(),
              current: (c) => {
                const id = this.verify(getCookie(c, PROFILE_COOKIE));
                const profile = id ? this.row(id) : null;
                if (profile) return { id: profile.id, name: profile.name };
                const entry = this.enrollments.get(c);
                if (!entry || entry.connected) return null;
                return { id: entry.plan.id, name: entry.plan.name, enrollment: entry.plan.sourceId ? 'copy' : 'new' };
              },
              waiting: () =>
                pending().map(({ id, name, sourceId, pinHash }) => ({
                  id,
                  name,
                  enrollment: sourceId ? 'copy' : 'new',
                  locked: !!pinHash,
                })),
              unlock: (id, pin) => {
                if (this.row(id)) return this.pinOk(id, pin);
                const plan = pending().find((candidate) => candidate.id === id);
                if (!plan) return { ok: false, error: '연결 대기가 끝났습니다.' };
                // 복사본은 원본과 PIN 시도 횟수를 공유한다.
                return this.pinOk(plan.sourceId ?? id, pin, plan.pinHash);
              },
              complete: (id, saveGrant) => this.enrollments.complete(id, (plan) => this.createProfile(plan, saveGrant)),
            },
            this.deps.clientDocuments,
          )
        : null;
    if (oauth) {
      app.use('/token', bodyLimit({ maxSize: 16 * 1024 }));
      app.use('*', oauth.publicRoutes);
      setInterval(() => void oauth.purge(), 60 * 60_000).unref();
    }
    const mcp = mcpRoutes(
      this.db,
      (id) => {
        this.appFor(id);
        return { store: this.storeFor(id), publish: this.publisher(id) };
      },
      this.notifier,
      config.host,
      oauth ?? undefined,
    );
    app.route('/mcp', mcp.remote);
    const setProfile = (c: Context, id: string) =>
      setCookie(c, PROFILE_COOKIE, this.sign(id), { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 60 * 60 * 24 * 365 });

    const api = new Hono();
    api.use('*', async (c, next) => {
      await next();
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Referrer-Policy', 'same-origin');
    });

    const museRequired = !this.deps.ai;
    const selected = (c: Context) => this.verify(getCookie(c, PROFILE_COOKIE));
    const required = (c: Context) => c.json({ error: '새 프로필은 Muse에서 연결해 주세요.' }, 409);
    const expired = (c: Context) => c.json({ error: '연결 대기가 끝났습니다. 프로필 목록을 다시 확인해 주세요.' }, 410);
    api.get('/', (c) => {
      const current = selected(c);
      const museSetup = current && museRequired && museSetupState(this.storeFor(current).db);
      const entry = !current && this.enrollments.get(c);
      return c.json({
        profiles: this.list(),
        current,
        colors: PROFILE_COLORS,
        ...(museRequired && { museRequired, museAvailable: !!oauth }),
        ...(entry && oauth && { enrollment: enrollmentView(entry, oauth.origin, oauth.mcpUrl(entry.plan.id)) }),
        ...(museSetup && { museSetup }),
      });
    });

    api.use('/enrollment', bodyLimit({ maxSize: 8192 }));
    api.post('/enrollment', async (c) => {
      if (!museRequired || !oauth) return c.json({ error: 'Muse 연결 설정이 필요합니다.' }, 409);
      const body = await c.req.json().catch(() => null);
      if (selected(c) || this.enrollments.get(c)) return c.json({ error: '프로필 목록을 다시 확인해 주세요.' }, 409);
      if (body?.sourceId !== undefined && (typeof body.sourceId !== 'string' || !body.sourceId))
        return c.json({ error: '복사할 프로필을 확인해 주세요.' }, 400);
      const plan = this.plan(body, body?.sourceId);
      if ('error' in plan) return c.json({ error: plan.error }, plan.status);
      const entry = this.enrollments.start(c, plan);
      if (!entry) return c.json({ error: '연결 대기가 많습니다. 잠시 뒤 다시 시도해 주세요.' }, 429);
      return c.json(enrollmentView(entry, oauth.origin, oauth.mcpUrl(entry.plan.id)), 202);
    });

    api.post('/enrollment/:id/finish', (c) => {
      const entry = this.enrollments.get(c);
      if (!entry || entry.plan.id !== c.req.param('id') || selected(c)) return expired(c);
      if (!entry.connected) return c.json({ connected: false }, 202);
      const profile = this.row(entry.plan.id);
      this.enrollments.discard(c);
      if (!profile || profile.pin_hash !== entry.plan.pinHash) return expired(c);
      setProfile(c, profile.id);
      return c.json({ connected: true });
    });

    api.delete('/enrollment/:id', (c) => {
      const entry = this.enrollments.get(c);
      if (!entry || entry.plan.id !== c.req.param('id')) return expired(c);
      this.enrollments.discard(c);
      if (entry.connected) return c.json({ error: '이미 프로필이 만들어졌습니다.' }, 409);
      return c.body(null, 204);
    });

    // 서버가 직접 AI를 제공하는 이전 모드에서만 연결 없이 추가할 수 있다.
    const legacyCreate = async (c: Context, sourceId?: string) => {
      if (museRequired) return required(c);
      const plan = this.plan(await c.req.json().catch(() => null), sourceId);
      if ('error' in plan) return c.json({ error: plan.error }, plan.status);
      try {
        this.createProfile(plan);
      } catch {
        return c.json({ error: '프로필을 만들 수 없습니다. 다시 시도해 주세요.' }, 500);
      }
      if (!sourceId) setProfile(c, plan.id);
      return c.json(
        this.list().find((profile) => profile.id === plan.id),
        201,
      );
    };
    api.post('/', (c) => legacyCreate(c));
    api.post('/:id/copy', (c) => legacyCreate(c, c.req.param('id')));

    api.post('/:id/select', async (c) => {
      const id = c.req.param('id');
      if (!this.row(id)) return c.json({ error: '프로필을 찾을 수 없습니다.' }, 404);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const check = this.pinOk(id, body?.pin);
      if (!check.ok) return c.json({ error: check.error }, check.status);
      this.enrollments.discard(c);
      setProfile(c, id);
      return c.json({ current: id });
    });

    api.post('/leave', (c) => {
      this.enrollments.discard(c);
      deleteCookie(c, PROFILE_COOKIE, { path: '/' });
      return c.body(null, 204);
    });

    /** 이름, 색, PIN 바꾸기. PIN을 건 프로필은 지금 PIN이 필요하다. */
    api.patch('/:id', async (c) => {
      const id = c.req.param('id');
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const row = this.row(id);
      if (!row) return c.json({ error: '프로필을 찾을 수 없습니다.' }, 404);
      const check = this.pinOk(id, body?.currentPin);
      if (!check.ok) return c.json({ error: check.error }, check.status);

      const name = body?.name === undefined ? row.name : cleanName(body.name);
      if (!name) return c.json({ error: '프로필 이름을 입력해 주세요.' }, 400);
      if (body?.name !== undefined && this.rows().some((r) => r.name === name && r.id !== id)) {
        return c.json({ error: '같은 이름의 프로필이 있습니다.' }, 409);
      }
      const color = body?.color === undefined ? row.color : cleanColor(body.color);
      if (!color) return c.json({ error: '고를 수 없는 색입니다.' }, 400);

      let pinHash = row.pin_hash;
      if (body?.pin !== undefined) {
        if (body.pin === null || body.pin === '') pinHash = null;
        else if (validPin(body.pin)) pinHash = hashPin(body.pin);
        else return c.json({ error: 'PIN은 숫자 4자리입니다.' }, 400);
      }

      this.db.prepare('UPDATE profiles SET name = ?, color = ?, pin_hash = ? WHERE id = ?').run(name, color, pinHash, id);
      return c.json(this.list().find((p) => p.id === id));
    });

    /** 프로필과 그 데이터 삭제. 기본 프로필은 지우지 않는다 (전체 프로필의 연결 설정이 들어 있다). */
    api.delete('/:id', async (c) => {
      const id = c.req.param('id');
      if (id === DEFAULT_PROFILE) return c.json({ error: '기본 프로필은 지울 수 없습니다. 이름과 색은 바꿀 수 있습니다.' }, 400);
      if (!this.row(id)) return c.json({ error: '프로필을 찾을 수 없습니다.' }, 404);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const check = this.pinOk(id, body?.pin);
      if (!check.ok) return c.json({ error: check.error }, check.status);
      if (oauth) {
        for (const grant of await oauth.grants(id)) {
          await oauth.revoke(id, grant.id);
          await mcp.forget(id, `grant:${grant.id}`);
        }
      }
      await this.notifier.removeOwner(id);
      this.db.prepare('DELETE FROM profiles WHERE id = ?').run(id);
      this.stores.get(id)?.close();
      this.stores.delete(id);
      this.apps.delete(id);
      rmSync(join(config.dataDir, 'profiles', id), { recursive: true, force: true });
      if (this.verify(getCookie(c, PROFILE_COOKIE)) === null) deleteCookie(c, PROFILE_COOKIE, { path: '/' });
      return c.body(null, 204);
    });

    app.use('/api/*', privateApiResponses);
    app.use('*', authMiddleware({ bindHost: config.host, account: config.account, oauthLogin: !!oauth }));
    if (oauth) app.route('/', oauth.consentRoutes);
    app.route('/api/profiles', api);

    // 다른 탭에서 프로필을 바꾼 뒤 예전 화면에서 연결이나 공고 이미지를 변경하지 않도록 한다.
    app.use('/api/*', async (c, next) => {
      const expected = c.req.header('X-Dym-Profile');
      if (expected !== undefined && expected !== this.verify(getCookie(c, PROFILE_COOKIE))) {
        return c.json({ error: '선택한 프로필이 바뀌었습니다. 프로필을 다시 골라 주세요.', code: 'profile_required' }, 409);
      }
      await next();
    });
    app.get('/api/mcp/oauth', async (c) => {
      const id = this.verify(getCookie(c, PROFILE_COOKIE));
      if (!id) return c.json({ error: '프로필을 먼저 골라 주세요.', code: 'profile_required' }, 409);
      const grants = oauth ? await oauth.grants(id) : [];
      return c.json({
        issuer: oauth?.origin ?? null,
        mcpUrl: oauth?.mcpUrl(id) ?? null,
        grants: grants.map((g) => ({ ...g, lastPoll: mcp.lastPoll(id, `grant:${g.id}`) })),
      });
    });
    app.delete('/api/mcp/oauth/:id', async (c) => {
      const profile = this.verify(getCookie(c, PROFILE_COOKIE));
      if (!profile) return c.json({ error: '프로필을 먼저 골라 주세요.', code: 'profile_required' }, 409);
      const grantId = c.req.param('id');
      if (!oauth || !(await oauth.revoke(profile, grantId))) return c.json({ error: 'OAuth 연결을 찾을 수 없습니다.' }, 404);
      // 연결이 만든 MCP 이벤트 구독, 안 읽은 알림 위치, 마지막 확인 기록도 함께 지운다.
      await mcp.forget(profile, `grant:${grantId}`);
      return c.body(null, 204);
    });

    const integrations = new Hono();
    integrations.route(
      '/webhooks',
      new Hono().all('*', (c) => {
        const id = this.verify(getCookie(c, PROFILE_COOKIE));
        if (!id) return c.json({ error: '프로필을 먼저 골라 주세요.', code: 'profile_required' }, 409);
        const url = new URL(c.req.url);
        url.pathname = url.pathname.slice('/api/integrations/webhooks'.length) || '/';
        return integrationRoutes(this.notifier, id).fetch(new Request(url, c.req.raw));
      }),
    );
    app.use('/api/integrations/*', bodyLimit({ maxSize: 32 * 1024 }));
    app.route('/api/integrations', integrations);
    app.use('/api/mcp/keys', bodyLimit({ maxSize: 8192 }));
    app.use('/api/mcp/keys/*', bodyLimit({ maxSize: 8192 }));
    app.get('/api/mcp/keys', (c) => {
      const id = this.verify(getCookie(c, PROFILE_COOKIE));
      if (!id) return c.json({ error: '프로필을 먼저 골라 주세요.', code: 'profile_required' }, 409);
      return c.json(mcp.list(id));
    });
    app.post('/api/mcp/keys', async (c) => {
      const id = this.verify(getCookie(c, PROFILE_COOKIE));
      if (!id) return c.json({ error: '프로필을 먼저 골라 주세요.', code: 'profile_required' }, 409);
      if (c.req.header('Content-Type')?.split(';')[0] !== 'application/json') return c.json({ error: 'JSON 요청이 필요합니다.' }, 415);
      const body = await c.req.json().catch(() => null);
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 60 || /\p{Cc}/u.test(name)) return c.json({ error: '연결 이름을 1~60자로 입력해 주세요.' }, 400);
      if (body.write !== undefined && typeof body.write !== 'boolean') return c.json({ error: '수정 권한은 true 또는 false로 지정해 주세요.' }, 400);
      const keys = mcp.list(id);
      if (keys.length >= 20) return c.json({ error: '연결 키는 프로필당 20개까지 만들 수 있습니다.' }, 409);
      if (keys.some((key) => key.name === name)) return c.json({ error: '같은 이름의 연결 키가 있습니다.' }, 409);
      return c.json(mcp.issueNamed(id, name, body.write === true), 201);
    });
    app.delete('/api/mcp/keys/:keyId', (c) => {
      const id = this.verify(getCookie(c, PROFILE_COOKIE));
      if (!id) return c.json({ error: '프로필을 먼저 골라 주세요.', code: 'profile_required' }, 409);
      return mcp.revoke(id, c.req.param('keyId')) ? c.body(null, 204) : c.json({ error: '연결 키를 찾을 수 없습니다.' }, 404);
    });

    // 그 밖의 API는 고른 프로필의 앱이 받는다. 프로필을 고르지 않았으면 409로 알려 주고 화면이 고르기로 보낸다.
    app.all('/api/*', (c) => {
      const id = this.verify(getCookie(c, PROFILE_COOKIE));
      const path = c.req.path;
      if (path === '/api/account/password') return this.appFor(DEFAULT_PROFILE).fetch(c.req.raw);
      if (!id) {
        if (path === '/api/info' || (this.deps.ai && (path === '/api/ai/providers' || path === '/api/ai/default' || path.startsWith('/api/ai/providers/'))))
          return this.appFor(DEFAULT_PROFILE).fetch(c.req.raw);
        return c.json({ error: '프로필을 먼저 골라 주세요.', code: 'profile_required' }, 409);
      }
      if (path === '/api/mcp/key') {
        if (c.req.method === 'GET') return c.json(mcp.status(id));
        if (c.req.method === 'POST') {
          if (c.req.header('Content-Type')?.split(';')[0] !== 'application/json') return c.json({ error: 'JSON 요청이 필요합니다.' }, 415);
          return c.json(mcp.issue(id), 201);
        }
        if (c.req.method === 'DELETE') {
          mcp.revoke(id);
          return c.body(null, 204);
        }
        return c.body(null, 405, { Allow: 'GET, POST, DELETE' });
      }
      return this.appFor(id).fetch(c.req.raw);
    });

    // 화면, 로그인, 글꼴은 기본 앱이 낸다.
    app.all('*', (c) => this.appFor(DEFAULT_PROFILE).fetch(c.req.raw));
    return app;
  }
}
