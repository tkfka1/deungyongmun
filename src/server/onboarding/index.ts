// 처음 설정: 시작 방법, 내 기본 정보(프로필), AI 연결. /api/onboarding 아래에 붙는다.
// 기본 정보는 app_settings에 저장해 두고, 나중에 「새 이력서」를 만들 때도 채워 넣는다.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import type { Basics, Resume } from '../../shared/resume.js';
import { sampleResume } from '../../shared/sample.js';
import type { FeatureModule } from '../context.js';

const DONE_KEY = 'onboarding.done';
const PROFILE_KEY = 'profile.basics';
export const SAMPLE_TITLE = '예시 이력서 (가상 인물)';

const MAX = { name: 100, headline: 200, email: 200, phone: 50, link: 300, links: 10 };

function ensureTable(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
}

function getSetting(db: DatabaseSync, key: string): string | null {
  const r = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return r?.value ?? null;
}

function setSetting(db: DatabaseSync, key: string, value: string | null) {
  if (value === null) db.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
  else db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
}

/** 저장된 내 기본 정보. 없으면 null. */
export function savedProfile(db: DatabaseSync): Basics | null {
  ensureTable(db);
  const raw = getSetting(db, PROFILE_KEY);
  if (!raw) return null;
  try {
    return cleanBasics(JSON.parse(raw));
  } catch {
    return null;
  }
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** 느슨한 입력 → Basics. 이름이 없으면 null. */
export function cleanBasics(value: unknown): Basics | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const name = str(v.name, MAX.name);
  if (!name) return null;
  const basics: Basics = { name, links: [] };
  const headline = str(v.headline, MAX.headline);
  const email = str(v.email, MAX.email);
  const phone = str(v.phone, MAX.phone);
  if (headline) basics.headline = headline;
  if (email) basics.email = email;
  if (phone) basics.phone = phone;
  if (Array.isArray(v.links))
    basics.links = v.links
      .map((l) => str(l, MAX.link))
      .filter(Boolean)
      .slice(0, MAX.links);
  return basics;
}

const sid = () => `s-${randomUUID().replace(/-/g, '').slice(0, 10)}`;

/** 기본 정보와 빈 기본 섹션이 들어간 새 이력서. */
export function starterResume(basics: Basics): Resume {
  return {
    version: 1,
    basics: structuredClone(basics),
    sections: [
      { id: sid(), kind: 'summary', title: '자기소개', entries: [] },
      { id: sid(), kind: 'experience', title: '경력', entries: [] },
      { id: sid(), kind: 'projects', title: '프로젝트', entries: [] },
      { id: sid(), kind: 'skills', title: '기술', entries: [] },
      { id: sid(), kind: 'education', title: '학력', entries: [] },
    ],
  };
}

/** 손대지 않은 예시 이력서만 지운다 (사용자가 고쳤으면 남긴다). */
function removeUntouchedSample(db: DatabaseSync): boolean {
  const rows = db.prepare('SELECT id, data FROM resumes WHERE title = ?').all(SAMPLE_TITLE) as { id: string; data: string }[];
  const sample = JSON.stringify(sampleResume);
  let removed = false;
  for (const r of rows) {
    if (r.data === sample) {
      db.prepare('DELETE FROM resumes WHERE id = ?').run(r.id);
      removed = true;
    }
  }
  return removed;
}

export const onboardingModule: FeatureModule = {
  name: 'onboarding',
  migrate(db) {
    ensureTable(db);
  },
  routes(ctx) {
    const { db, store } = ctx;
    const app = new Hono();

    app.get('/', (c) => {
      const done = getSetting(db, DONE_KEY) !== null;
      const resumes = store.listResumes();
      return c.json({
        done,
        profile: savedProfile(db),
        hasOwnResume: resumes.some((r) => r.title !== SAMPLE_TITLE),
      });
    });

    app.put('/profile', async (c) => {
      const basics = cleanBasics(await c.req.json().catch(() => null));
      if (!basics) return c.json({ error: '이름을 입력해 주세요.' }, 400);
      setSetting(db, PROFILE_KEY, JSON.stringify(basics));
      return c.json(basics);
    });

    app.post('/', async (c) => {
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const start = body?.start;
      if (start !== 'write' && start !== 'import' && start !== 'explore') {
        return c.json({ error: 'start는 write, import, explore 중 하나여야 합니다.' }, 400);
      }
      let created: { id: string; title: string } | null = null;
      if (start === 'write') {
        const basics = cleanBasics(body?.basics);
        if (!basics) return c.json({ error: '이름을 입력해 주세요.' }, 400);
        setSetting(db, PROFILE_KEY, JSON.stringify(basics));
        const r = store.createResume(`${basics.name} 이력서`, starterResume(basics));
        ctx.publish?.('document.created', { id: r.id });
        created = { id: r.id, title: r.title };
      }
      const removedSample = start !== 'explore' && body?.removeSample === true ? removeUntouchedSample(db) : false;
      setSetting(db, DONE_KEY, new Date().toISOString());
      return c.json({ resume: created, removedSample });
    });

    /** 설정 화면의 「처음 설정 다시 하기」 */
    app.delete('/', (c) => {
      setSetting(db, DONE_KEY, null);
      return c.body(null, 204);
    });

    return app;
  },
};
