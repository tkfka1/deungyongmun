// 이력서 편집·가져오기. /api/editor 아래에 붙는다.
// 이력서 내용 저장(PUT /api/resumes/:id)은 app.ts에 있다. 여기는 만들기, 복제, 삭제, 가져오기, 내보내기.
import { Hono, type Context } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import { validateResume, type Resume } from '../../shared/resume.js';
import { AiNotConfiguredError } from '../ai/types.js';
import type { AppContext, FeatureModule } from '../context.js';
import { savedProfile, starterResume } from '../onboarding/index.js';
import { coerceResume, emptyResume, extractJsonObject, IMPORT_SYSTEM_PROMPT, importPrompt, reassignIds } from './importer.js';

const MAX_TITLE = 200;
const MAX_IMPORT_TEXT = 60_000;

const NOT_FOUND = '이력서를 찾을 수 없습니다.';

async function readBody(c: Context): Promise<Record<string, unknown> | null> {
  const body = await c.req.json().catch(() => null);
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
}

function cleanTitle(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim().slice(0, MAX_TITLE);
  return t || null;
}

/** 느슨한 값 → 새 id가 붙은, 검사를 통과한 Resume. 실패하면 이유. */
function toImported(value: unknown): { data: Resume } | { error: string } {
  const coerced = coerceResume(value);
  if (!coerced) return { error: '이력서 형식이 아닙니다.' };
  const data = reassignIds(coerced);
  const problem = validateResume(data);
  return problem ? { error: problem } : { data };
}

function downloadName(title: string): string {
  const safe = title.replace(/[\\/:*?"<>|\r\n]/g, '').trim() || 'resume';
  return `${safe}.json`;
}

function cleanDocumentType(value: unknown): string | null {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && name.length <= 20 && !/\p{Cc}/u.test(name) ? name : null;
}

export const profileModule: FeatureModule = {
  name: 'editor',
  migrate(_db: DatabaseSync) {},
  routes(ctx: AppContext) {
    const { store, db, ai } = ctx;
    const app = new Hono();

    app.get('/document-types', (c) => c.json(store.documentTypes()));
    app.post('/document-types', async (c) => {
      const body = await readBody(c);
      const name = cleanDocumentType(body?.name);
      if (!name) return c.json({ error: '문서 탭 이름을 1~20자로 입력해 주세요.' }, 400);
      if (!store.addDocumentType(name)) return c.json({ error: '같은 이름의 문서 탭이 있습니다.' }, 409);
      return c.json(store.documentTypes(), 201);
    });

    app.patch('/document-types/:name', async (c) => {
      const body = await readBody(c);
      const name = cleanDocumentType(body?.name);
      if (!name) return c.json({ error: '문서 탭 이름을 1~20자로 입력해 주세요.' }, 400);
      const result = store.renameDocumentType(c.req.param('name'), name);
      if (result === 'missing') return c.json({ error: '문서 탭을 찾을 수 없습니다.' }, 404);
      if (result === 'duplicate') return c.json({ error: '같은 이름의 문서 탭이 있습니다.' }, 409);
      return c.json(store.documentTypes());
    });

    app.post('/resumes', async (c) => {
      const body = await readBody(c);
      const title = cleanTitle(body?.title);
      if (!title) return c.json({ error: 'title이 필요합니다.' }, 400);
      // 처음 설정에서 저장한 내 기본 정보가 있으면 채워서 만든다.
      const profile = savedProfile(db);
      let data: Resume = profile ? starterResume(profile) : emptyResume();
      if (body?.data !== undefined) {
        const problem = validateResume(body.data);
        if (problem) return c.json({ error: problem }, 400);
        data = body.data as Resume;
      }
      const type = body?.documentType;
      if (type !== undefined && (typeof type !== 'string' || !store.documentTypes().includes(type))) {
        return c.json({ error: '문서 유형을 확인해 주세요.' }, 400);
      }
      const documentType = typeof type === 'string' ? type : store.defaultDocumentType();
      if (documentType !== '이력서' && body?.data === undefined) {
        data = {
          ...data,
          sections: [
            {
              id: 'document-body',
              kind: 'custom',
              title: documentType,
              entries: [{ id: 'document-entry', title: '본문', text: { id: 'document-text', text: '' }, bullets: [] }],
            },
          ],
        };
      }
      const record = store.createResume(title, data, documentType);
      ctx.publish?.('document.created', { id: record.id });
      return c.json(record, 201);
    });

    app.post('/resumes/:id/duplicate', async (c) => {
      const src = store.getResume(c.req.param('id'));
      if (!src) return c.json({ error: NOT_FOUND }, 404);
      const body = await readBody(c);
      const title = cleanTitle(body?.title) ?? `${src.title} (복사본)`.slice(0, MAX_TITLE);
      const record = store.createResume(title, structuredClone(src.data), src.documentType);
      ctx.publish?.('document.created', { id: record.id });
      return c.json(record, 201);
    });

    app.delete('/resumes/:id', (c) => {
      // 체크·메모(annotations)는 외래 키 ON DELETE CASCADE로 같이 지워진다.
      const res = db.prepare('DELETE FROM resumes WHERE id = ?').run(c.req.param('id'));
      if (res.changes) ctx.publish?.('document.deleted', { id: c.req.param('id') });
      return res.changes ? c.body(null, 204) : c.json({ error: NOT_FOUND }, 404);
    });

    app.get('/resumes/:id/export', (c) => {
      const r = store.getResume(c.req.param('id'));
      if (!r) return c.json({ error: NOT_FOUND }, 404);
      const name = downloadName(r.title);
      return c.body(JSON.stringify(r.data, null, 2), 200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="resume.json"; filename*=UTF-8''${encodeURIComponent(name)}`,
      });
    });

    app.post('/import/json', async (c) => {
      const body = await readBody(c);
      const value = body?.data;
      if (!value || typeof value !== 'object' || (value as { version?: unknown }).version !== 1) {
        return c.json({ error: '등용문 이력서 JSON이 아닙니다. (version: 1이 필요합니다)' }, 400);
      }
      const out = toImported(value);
      return 'error' in out ? c.json({ error: out.error }, 400) : c.json(out);
    });

    app.post('/import/text', async (c) => {
      const body = await readBody(c);
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      if (!text) return c.json({ error: '가져올 이력서 내용을 붙여 넣으세요.' }, 400);
      if (text.length > MAX_IMPORT_TEXT) {
        return c.json({ error: `내용이 너무 깁니다. ${MAX_IMPORT_TEXT.toLocaleString('ko-KR')}자 이하로 줄여 주세요.` }, 400);
      }
      let reply: string;
      try {
        reply = (await ai.complete({ system: IMPORT_SYSTEM_PROMPT, prompt: importPrompt(text) })).text;
      } catch (err) {
        if (err instanceof AiNotConfiguredError) return c.json({ error: err.message }, 409);
        console.error('[editor/import]', err);
        return c.json({ error: 'AI 호출에 실패했습니다. 잠시 후 다시 시도하세요.' }, 502);
      }
      const parsed = extractJsonObject(reply);
      if (!parsed) return c.json({ error: 'AI 응답에서 이력서 JSON을 찾지 못했습니다. 다시 시도하세요.' }, 502);
      const out = toImported(parsed);
      if ('error' in out) return c.json({ error: `AI가 만든 이력서 형식이 올바르지 않습니다: ${out.error}` }, 502);
      return c.json(out);
    });

    return app;
  },
};
