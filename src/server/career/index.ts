import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { isCareerDate } from '../../shared/careerDates.js';
import type { CareerCategory, CareerDraft } from '../../shared/career.js';
import { AiNotConfiguredError } from '../ai/types.js';
import type { FeatureModule } from '../context.js';
import { savedProfile } from '../onboarding/index.js';
import { emptyResume, extractJsonObject } from '../profile/importer.js';
import { careerGraph, profileGraph, readCategories, readGraph, saveCategory, saveItem, saveMemo } from './graph.js';
import { interviewInput, interviewPrompts } from './interview.js';
import { addCareerItems } from './resume.js';

function string(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function draftFrom(value: unknown, categories: CareerCategory[]): CareerDraft | null {
  if (!value || typeof value !== 'object') return null;
  const { items, links } = value as Partial<CareerDraft>;
  if (!Array.isArray(items) || items.length < 1 || items.length > 30 || !Array.isArray(links) || links.length > 60) return null;
  const normalized = items.map((i) => ({
    kind: string(i?.kind, 64),
    name: string(i?.name, 120),
    detail: string(i?.detail, 1000),
  }));
  if (normalized.some((item) => !item.name || !categories.some((category) => category.id === item.kind))) return null;
  if (links.some((l) => !l || ![l.from, l.to].every((n) => Number.isInteger(n) && n >= 0 && n < items.length) || !string(l.label, 80))) return null;
  return { items: normalized, links: links.map(({ from, to, label }) => ({ from, to, label: string(label, 80) })) };
}

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
const careerDate = z.string().refine((date) => date === '' || isCareerDate(date));
const period = z.object({ start: careerDate, end: careerDate, ongoing: z.boolean() }).refine(({ start, end, ongoing }) => {
  if (!end) return true;
  // 연도와 월처럼 정밀도가 다른 날짜는 양쪽 모두에서 확인되는 부분만 비교한다.
  return !ongoing && start.slice(0, end.length) <= end.slice(0, start.length);
});
const itemInput = z.object({
  name: z.string().trim().min(1).max(120),
  categoryId: z.string().trim().min(1).max(64),
  comment: z.string().trim().max(4000),
  detail: z.string().trim().max(8000).nullish(),
  period: period.nullish(),
  links: z
    .array(z.object({ to: z.string().min(1).max(64), label: z.string().trim().min(1).max(80) }))
    .max(200)
    .optional(),
});

const SYSTEM = `사용자가 던진 경력 메모를 사실에 근거해 분류한다. 원문에서 확인할 수 없는 수치, 날짜, 역할, 관계를 만들지 않는다.
불확실한 내용은 detail에 불확실하다고 적는다. 알 수 없는 세부 내용은 빈 문자열을 쓴다.
기존 항목 후보와 같은 대상임이 명확할 때만 기존 name과 kind를 그대로 사용한다.
JSON만 출력한다. 형태는 {"items":[{"kind":"projects","name":"정산 배치","detail":"운영팀과 장애 대응"}],"links":[{"from":0,"to":1,"label":"사용 기술"}]}.
kind는 categories에 적힌 분류 id 중 하나다. 분류 이름을 참고해 선택한다. items는 최대 30개, links는 최대 60개.
from과 to는 items의 0부터 시작하는 인덱스다. 하나의 항목만 있으면 links는 빈 배열이다.`;

export const careerModule: FeatureModule = {
  name: 'career',
  migrate() {},
  routes({ ai, store, db, publish }) {
    const app = new Hono();
    const path = store.path + '.career.lbug';
    const graph = () => profileGraph(store.path);
    app.onError((error, c) => {
      console.error('[career]', error.message);
      return c.json({ error: '경력 기록을 처리하지 못했습니다. 다시 시도해 주세요.' }, 500);
    });

    app.get('/', (c) => c.json(graph()));
    app.post('/interview', async (c) => {
      const input = interviewInput.safeParse(await c.req.json().catch(() => null));
      if (!input.success) return c.json({ error: '인터뷰 항목을 확인해 주세요.' }, 400);
      const questions = await interviewPrompts(ai, input.data, c.req.raw.signal);
      return c.json({ questions });
    });

    app.post('/organize', async (c) => {
      const body = await c.req.json().catch(() => null);
      const text = string(body?.text, 8001);
      if (!text || text.length > 8000) return c.json({ error: '경력 메모를 1~8,000자로 입력해 주세요.' }, 400);
      const { items, categories } = graph();
      const candidates = items
        .filter(({ name }) => text.toLowerCase().includes(name.toLowerCase()))
        .slice(0, 30)
        .map(({ name, categoryId }) => ({ name, kind: categoryId }));
      try {
        const result = await ai.complete({
          system: SYSTEM,
          prompt: JSON.stringify({ memo: text, categories, candidates }),
          signal: c.req.raw.signal,
          timeoutMs: 90_000,
        });
        const draft = draftFrom(extractJsonObject(result.text), categories);
        return draft ? c.json(draft) : c.json({ error: 'AI가 정리 결과를 읽을 수 있는 형식으로 보내지 않았습니다. 다시 시도해 주세요.' }, 502);
      } catch (err) {
        if (err instanceof AiNotConfiguredError) return c.json({ error: err.message }, 409);
        return c.json({ error: 'AI 정리에 실패했습니다. 다시 시도해 주세요.' }, 502);
      }
    });

    app.post('/memos', async (c) => {
      const body = await c.req.json().catch(() => null);
      const text = string(body?.text, 8001);
      const draft = draftFrom(body?.draft, graph().categories);
      if (!text || text.length > 8000 || !draft) return c.json({ error: '메모와 정리한 항목을 확인해 주세요.' }, 400);
      const updated = careerGraph(path, (conn) => {
        saveMemo(conn, text, draft);
        return readGraph(conn);
      });
      publish?.('career.updated', {});
      return c.json(updated, 201);
    });

    app.post('/categories', async (c) => {
      const body = await c.req.json().catch(() => null);
      const name = string(body?.name, 61);
      if (!name || name.length > 60 || (body?.id !== undefined && typeof body.id !== 'string')) {
        return c.json({ error: '분류 이름을 1~60자로 입력해 주세요.' }, 400);
      }
      const result = careerGraph(path, (conn) => {
        const categories = readCategories(conn);
        const id = typeof body.id === 'string' ? body.id : randomUUID();
        if (body.id !== undefined && !categories.some((category) => category.id === id)) return c.json({ error: '분류를 찾을 수 없습니다.' }, 404);
        if (categories.some((category) => category.id !== id && category.name.normalize('NFKC').toLowerCase() === name.normalize('NFKC').toLowerCase())) {
          return c.json({ error: '같은 이름의 분류가 있습니다.' }, 409);
        }
        saveCategory(conn, id, name);
        return c.json(readGraph(conn));
      });
      if (result.ok) publish?.('career.updated', {});
      return result;
    });

    app.post('/items/:id?', async (c) => {
      const parsed = itemInput.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) {
        const field = parsed.error.issues[0]?.path[0];
        if (field === 'period') return c.json({ error: '날짜 형식과 시작일, 종료일을 확인해 주세요.' }, 400);
        if (field === 'links') return c.json({ error: '연결 대상과 관계 이름을 확인해 주세요.' }, 400);
        return c.json({ error: '이름, 분류, 세부 내용과 코멘트를 확인해 주세요.' }, 400);
      }
      const id = c.req.param('id');
      const { categoryId, name, links } = parsed.data;
      let savedId: string | undefined;
      const result = careerGraph(path, (conn) => {
        const current = readGraph(conn);
        const previous = current.items.find((item) => item.id === id);
        if (id && !previous) return c.json({ error: '경력 기록을 찾을 수 없습니다.' }, 404);
        if (!current.categories.some((category) => category.id === categoryId)) return c.json({ error: '분류를 찾을 수 없습니다.' }, 404);
        if (current.items.some((item) => item.id !== id && item.categoryId === categoryId && normalize(item.name) === normalize(name))) {
          return c.json({ error: '이 분류에 같은 이름의 경력 기록이 있습니다.' }, 409);
        }
        if (links) {
          const targets = new Set(current.items.map((item) => item.id));
          if (links.some(({ to }) => to === id || !targets.has(to))) return c.json({ error: '같은 프로필의 다른 기록을 연결해 주세요.' }, 400);
          if (new Set(links.map(({ to, label }) => `${to}:${normalize(label)}`)).size !== links.length) {
            return c.json({ error: '같은 기록에 동일한 관계가 두 번 들어갔습니다.' }, 400);
          }
        }
        savedId = saveItem(conn, previous, parsed.data);
        return c.json(readGraph(conn), id ? 200 : 201);
      });
      if (savedId) publish?.('career.updated', { id: savedId });
      return result;
    });

    app.post('/resume', async (c) => {
      const body = await c.req.json().catch(() => null);
      const ids: unknown = body?.ids;
      if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > 100 || ids.some((id) => typeof id !== 'string'))) {
        return c.json({ error: '이력서에 넣을 경력 기록을 확인해 주세요.' }, 400);
      }
      const selected = Array.isArray(ids) ? new Set(ids) : null;
      const items = graph().items.filter((item) => !selected || selected.has(item.id));
      if (selected && items.length !== selected.size) return c.json({ error: '경력 기록이 바뀌었습니다. 다시 시도해 주세요.' }, 409);
      if (!items.length) return c.json({ error: '먼저 경력 기록을 저장해 주세요.' }, 400);
      const base = emptyResume();
      const resume = addCareerItems({ ...base, basics: savedProfile(db) ?? base.basics, sections: [] }, items);
      if (!resume.sections.length) return c.json({ error: '이력서에 표시할 항목이 없습니다. 경력 기록의 이름과 분류를 확인해 주세요.' }, 422);
      const record = store.createResume('경력 기록으로 만든 이력서', resume);
      publish?.('document.created', { id: record.id });
      return c.json(record, 201);
    });

    return app;
  },
};
