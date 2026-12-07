import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { CAREER_KINDS, type CareerDraft, type CareerKind } from '../../shared/career.js';
import type { Resume } from '../../shared/resume.js';
import { AiNotConfiguredError } from '../ai/types.js';
import type { FeatureModule } from '../context.js';
import { savedProfile } from '../onboarding/index.js';
import { emptyResume, extractJsonObject } from '../profile/importer.js';
import { careerGraph, readGraph, saveMemo } from './graph.js';

function string(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function draftFrom(value: unknown): CareerDraft | null {
  if (!value || typeof value !== 'object') return null;
  const { items, links } = value as Partial<CareerDraft>;
  if (!Array.isArray(items) || items.length < 1 || items.length > 30 || !Array.isArray(links) || links.length > 60) return null;
  const normalized = items.map((i) => ({
    kind: string(i?.kind, 30) as CareerKind,
    name: string(i?.name, 120),
    detail: string(i?.detail, 1000),
  }));
  if (normalized.some((item) => !item.name || !Object.hasOwn(CAREER_KINDS, item.kind))) return null;
  if (links.some((l) => !l || ![l.from, l.to].every((n) => Number.isInteger(n) && n >= 0 && n < items.length) || !string(l.label, 80))) return null;
  return { items: normalized, links: links.map(({ from, to, label }) => ({ from, to, label: string(label, 80) })) };
}

const SYSTEM = `사용자가 던진 경력 메모를 사실에 근거해 분류한다. 원문에서 확인할 수 없는 수치, 날짜, 역할, 관계를 만들지 않는다.
불확실한 내용은 detail에 불확실하다고 적는다. 알 수 없는 세부 내용은 빈 문자열을 쓴다.
기존 항목 후보와 같은 대상임이 명확할 때만 기존 name과 kind를 그대로 사용한다.
JSON만 출력한다. 형태는 {"items":[{"kind":"projects","name":"정산 배치","detail":"운영팀과 장애 대응"}],"links":[{"from":0,"to":1,"label":"사용 기술"}]}.
kind는 experience, projects, skills, education, certifications, custom 중 하나다. items는 최대 30개, links는 최대 60개.
from과 to는 items의 0부터 시작하는 인덱스다. 하나의 항목만 있으면 links는 빈 배열이다.`;

export const careerModule: FeatureModule = {
  name: 'career',
  migrate() {},
  routes({ ai, store, db }) {
    const app = new Hono();
    const path = store.path + '.career.lbug';
    const graph = () => careerGraph(path, readGraph);
    app.onError((error, c) => {
      console.error('[career]', error.message);
      return c.json({ error: '경력 기록을 처리하지 못했습니다. 다시 시도해 주세요.' }, 500);
    });

    app.get('/', (c) => c.json(graph()));
    app.post('/organize', async (c) => {
      const body = await c.req.json().catch(() => null);
      const text = string(body?.text, 8001);
      if (!text || text.length > 8000) return c.json({ error: '경력 메모를 1~8,000자로 입력해 주세요.' }, 400);
      const candidates = graph()
        .items.filter(({ name }) => text.toLowerCase().includes(name.toLowerCase()))
        .slice(0, 30)
        .map(({ name, kind }) => ({ name, kind }));
      try {
        const result = await ai.complete({ system: SYSTEM, prompt: JSON.stringify({ memo: text, candidates }), signal: c.req.raw.signal, timeoutMs: 90_000 });
        const draft = draftFrom(extractJsonObject(result.text));
        return draft ? c.json(draft) : c.json({ error: 'AI가 정리 결과를 읽을 수 있는 형식으로 보내지 않았습니다. 다시 시도해 주세요.' }, 502);
      } catch (err) {
        if (err instanceof AiNotConfiguredError) return c.json({ error: err.message }, 409);
        return c.json({ error: 'AI 정리에 실패했습니다. 다시 시도해 주세요.' }, 502);
      }
    });

    app.post('/memos', async (c) => {
      const body = await c.req.json().catch(() => null);
      const text = string(body?.text, 8001);
      const draft = draftFrom(body?.draft);
      if (!text || text.length > 8000 || !draft) return c.json({ error: '메모와 정리한 항목을 확인해 주세요.' }, 400);
      return c.json(
        careerGraph(path, (conn) => {
          saveMemo(conn, text, draft);
          return readGraph(conn);
        }),
        201,
      );
    });

    app.post('/resume', async (c) => {
      const body = await c.req.json().catch(() => null);
      const ids: unknown = body?.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > 100) return c.json({ error: '이력서에 넣을 항목을 1~100개 선택해 주세요.' }, 400);
      const selected = new Set(ids);
      const items = graph().items.filter((i) => selected.has(i.id));
      if (items.length !== selected.size) return c.json({ error: '기록 목록을 새로고침한 뒤 다시 선택해 주세요.' }, 409);
      const resume: Resume = {
        ...emptyResume(),
        basics: savedProfile(db) ?? emptyResume().basics,
        sections: (Object.keys(CAREER_KINDS) as CareerKind[]).flatMap((kind) => {
          const group = items.filter((i) => i.kind === kind);
          if (!group.length) return [];
          return [
            {
              id: randomUUID(),
              kind,
              title: CAREER_KINDS[kind],
              entries: group.map((i) => ({
                id: randomUUID(),
                title: i.name,
                bullets: i.detail
                  .split('\n')
                  .filter(Boolean)
                  .map((text) => ({ id: randomUUID(), text })),
              })),
            },
          ];
        }),
      };
      return c.json(store.createResume('경력 기록으로 만든 이력서', resume), 201);
    });

    return app;
  },
};
