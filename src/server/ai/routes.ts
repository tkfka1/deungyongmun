import { collectItems, type Resume } from '../../shared/resume.js';
import { chatTargets } from '../../shared/chatTargets.js';
import { revisionBatches, wholeRevision } from './proofread.js';
import { isModelId } from './modelCatalog.js';
import type { Coverage } from '../../shared/coverage.js';
import { reviewCoverage } from './coverage.js';
// AI 연결 설정, 채팅, 수정 제안. /api/ai 아래에 붙는다.
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import type { JobPosting } from '../../shared/job.js';
import type { AppContext, FeatureModule } from '../context.js';
import { findPreset } from './catalog.js';
import type { AiManager } from './manager.js';
import { migrateAi } from './manager.js';
import { careerMaterial } from './careerMaterial.js';
import { profileGraph } from '../career/graph.js';
import { buildPrompt, checkProposals, parseReply, replaceItem, SYSTEM_PROMPT, type ParsedReply, type Question } from './proposals.js';
import { AiNotConfiguredError } from './types.js';

export type ProposalStatus = 'pending' | 'accepted' | 'rejected' | 'superseded' | 'stale';

export interface ProposalView {
  id: string;
  resumeId: string;
  messageId: string;
  itemId: string;
  before: string;
  after: string;
  reason: string;
  requirement: string | null;
  evidence: string[];
  addsClaims: boolean;
  newNumbers: string[];
  newTerms: string[];
  status: ProposalStatus;
  createdAt: string;
}

export interface MessageView {
  id: string;
  resumeId: string;
  role: 'user' | 'assistant';
  content: string;
  jobId: string | null;
  providerId: string | null;
  model?: string | null;
  questions: Question[];
  coverage: Coverage[];
  checkedIds: string[];
  createdAt: string;
}

function migrate(db: DatabaseSync) {
  migrateAi(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_messages (
      id TEXT PRIMARY KEY,
      resume_id TEXT NOT NULL REFERENCES resumes(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      job_id TEXT,
      provider_id TEXT,
      meta TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ai_messages_resume ON ai_messages (resume_id, created_at);
    CREATE TABLE IF NOT EXISTS ai_proposals (
      id TEXT PRIMARY KEY,
      resume_id TEXT NOT NULL REFERENCES resumes(id) ON DELETE CASCADE,
      message_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      before TEXT NOT NULL,
      after TEXT NOT NULL,
      reason TEXT NOT NULL,
      requirement TEXT,
      evidence TEXT NOT NULL DEFAULT '[]',
      adds_claims INTEGER NOT NULL DEFAULT 0,
      new_numbers TEXT NOT NULL DEFAULT '[]',
      new_terms TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ai_proposals_resume ON ai_proposals (resume_id, status);
  `);
}

const toProposal = (r: any): ProposalView => ({
  id: r.id,
  resumeId: r.resume_id,
  messageId: r.message_id,
  itemId: r.item_id,
  before: r.before,
  after: r.after,
  reason: r.reason,
  requirement: r.requirement,
  evidence: JSON.parse(r.evidence),
  addsClaims: !!r.adds_claims,
  newNumbers: JSON.parse(r.new_numbers),
  newTerms: JSON.parse(r.new_terms),
  status: r.status,
  createdAt: r.created_at,
});

const toMessage = (r: any): MessageView => {
  const meta = JSON.parse(r.meta);
  return {
    id: r.id,
    resumeId: r.resume_id,
    role: r.role,
    content: r.content,
    jobId: r.job_id,
    providerId: r.provider_id,
    model: meta.model ?? null,
    questions: meta.questions ?? [],
    coverage: meta.coverage ?? [],
    checkedIds: meta.checkedIds ?? [],
    createdAt: r.created_at,
  };
};

/** 공고 모듈의 jobs 테이블에서 공고를 읽는다. 테이블이 없거나 공고가 없으면 null. */
function readJob(db: DatabaseSync, id: string): Pick<JobPosting, 'id' | 'company' | 'title' | 'description'> | null {
  try {
    const r = db.prepare('SELECT id, company, title, description FROM jobs WHERE id = ?').get(id) as any;
    return r ? { id: r.id, company: r.company, title: r.title, description: r.description ?? '' } : null;
  } catch {
    return null;
  }
}

export function createAiRoutes(ctx: AppContext): Hono {
  const app = new Hono();
  const { db, store } = ctx;
  const manager = ctx.ai as Partial<AiManager>;
  const running = new Set<string>();

  const listMessages = (resumeId: string) =>
    (db.prepare('SELECT * FROM ai_messages WHERE resume_id = ? ORDER BY created_at').all(resumeId) as any[]).map(toMessage);
  const listProposals = (resumeId: string): ProposalView[] => {
    const all = db.prepare('SELECT * FROM ai_proposals WHERE resume_id = ? ORDER BY created_at').all(resumeId).map(toProposal);
    const pending = all.filter((p) => p.status === 'pending');
    if (!pending.length) return all;
    // 이전 버전의 제안과 이후에 인용 문장이 바뀐 제안도 조회·일괄 수락 시점에 다시 검사한다.
    const resume = store.getResume(resumeId)?.data;
    const checked = resume ? checkProposals(resume, pending, [], [], { stored: true }).accepted : [];
    const byItem = new Map(checked.map((p) => [p.itemId, p]));
    return all.map((p) => {
      if (p.status !== 'pending') return p;
      const current = byItem.get(p.itemId);
      if (!current || current.before !== p.before || current.after !== p.after) return { ...p, status: 'stale' };
      return { ...p, evidence: current.evidence, addsClaims: current.addsClaims, newNumbers: current.newNumbers, newTerms: current.newTerms };
    });
  };
  const getProposal = (id: string) => {
    const r = db.prepare('SELECT * FROM ai_proposals WHERE id = ?').get(id);
    return r ? toProposal(r) : null;
  };
  const setStatus = (id: string, status: ProposalStatus) => db.prepare('UPDATE ai_proposals SET status = ? WHERE id = ?').run(status, id);
  const addMessage = (m: Omit<MessageView, 'id' | 'createdAt'>): MessageView => {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    db.prepare('INSERT INTO ai_messages (id, resume_id, role, content, job_id, provider_id, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      id,
      m.resumeId,
      m.role,
      m.content,
      m.jobId,
      m.providerId,
      JSON.stringify({ questions: m.questions, coverage: m.coverage, checkedIds: m.checkedIds, model: m.model }),
      createdAt,
    );
    return { ...m, id, createdAt };
  };

  // ── 제공자 설정 ──
  const requireManager = () => {
    if (!manager.list) throw new Error('AI 관리자가 없습니다.');
    return manager as AiManager;
  };

  app.get('/providers', (c) => c.json(requireManager().list()));

  app.put('/providers/:id', async (c) => {
    const id = c.req.param('id');
    if (!findPreset(id)) return c.json({ error: '알 수 없는 제공자입니다.' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const opt = (k: string) => (body[k] === undefined ? undefined : typeof body[k] === 'string' ? (body[k] as string).trim().slice(0, 2000) : null);
    const baseUrl = opt('baseUrl');
    if (baseUrl && !/^https?:\/\//i.test(baseUrl)) return c.json({ error: '서버 주소는 http:// 또는 https://로 시작해야 합니다.' }, 400);
    requireManager().saveSetting(id, {
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      model: opt('model'),
      apiKey: opt('apiKey'),
      baseUrl,
    });
    return c.json(
      requireManager()
        .list()
        .find((p) => p.id === id),
    );
  });

  app.delete('/providers/:id', (c) => {
    requireManager().removeSetting(c.req.param('id'));
    return c.body(null, 204);
  });

  app.put('/default', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { providerId?: unknown };
    if (typeof body.providerId !== 'string' || !findPreset(body.providerId)) return c.json({ error: '알 수 없는 제공자입니다.' }, 400);
    requireManager().setDefault(body.providerId);
    return c.json({ ok: true });
  });

  app.get('/providers/:id/models', async (c) => {
    try {
      return c.json(await requireManager().models(c.req.param('id')));
    } catch {
      return c.json({ error: '모델 목록을 불러올 수 없습니다. AI 연결이 켜져 있는지 확인해 주세요.' }, 502);
    }
  });

  app.post('/providers/:id/test', async (c) => {
    const id = c.req.param('id');
    const started = Date.now();
    try {
      const r = await ctx.ai.complete({ providerId: id, prompt: '연결 확인입니다. "확인"이라고만 답하세요.', timeoutMs: 120_000 });
      return c.json({ ok: true, reply: r.text.slice(0, 200), seconds: (Date.now() - started) / 1000 });
    } catch (e) {
      return c.json({ ok: false, error: (e as Error).message, seconds: (Date.now() - started) / 1000 });
    }
  });

  // ── 대화와 제안 ──
  app.get('/resumes/:id/thread', (c) => {
    const id = c.req.param('id');
    if (!store.getResume(id)) return c.json({ error: '이력서를 찾을 수 없습니다.' }, 404);
    return c.json({ messages: listMessages(id), proposals: listProposals(id), running: running.has(id) });
  });

  app.delete('/resumes/:id/thread', (c) => {
    const id = c.req.param('id');
    db.prepare('DELETE FROM ai_messages WHERE resume_id = ?').run(id);
    db.prepare("DELETE FROM ai_proposals WHERE resume_id = ? AND status != 'accepted'").run(id);
    return c.body(null, 204);
  });

  app.post('/resumes/:id/chat', async (c) => {
    const resumeId = c.req.param('id');
    const record = store.getResume(resumeId);
    if (!record) return c.json({ error: '이력서를 찾을 수 없습니다.' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { message?: unknown; jobId?: unknown; providerId?: unknown; model?: unknown; itemIds?: unknown };
    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 4000) : '';
    if (!message) return c.json({ error: '메시지를 입력하세요.' }, 400);
    const jobId = typeof body.jobId === 'string' && body.jobId ? body.jobId : null;
    const providerId = typeof body.providerId === 'string' && body.providerId ? body.providerId : undefined;
    if (body.model !== undefined && !isModelId(body.model)) {
      return c.json({ error: '모델 이름을 확인해 주세요.' }, 400);
    }
    const model = typeof body.model === 'string' ? body.model : undefined;
    if (running.has(resumeId)) return c.json({ error: '이미 AI가 답하는 중입니다. 끝난 뒤 다시 보내 주세요.' }, 409);

    const job = jobId ? readJob(db, jobId) : null;
    if (jobId && !job) return c.json({ error: '선택한 공고를 찾을 수 없습니다.' }, 404);
    const annotations = store.listAnnotations(resumeId);
    const wanted = Array.isArray(body.itemIds) ? new Set(body.itemIds.filter((x): x is string => typeof x === 'string')) : null;
    const revision = wholeRevision(message);
    const current = collectItems(record.data);
    const selected = annotations.filter((a) => current.has(a.itemId));
    const checked = selected
      .filter((a) => !wanted || (revision && !wanted.size) || wanted.has(a.itemId))
      .map((a) => ({ itemId: a.itemId, comment: a.comment }));
    // 명시한 대상이 사라졌을 때 문서 전체로 확대하지 않는다. 예전 API의 itemIds: []는 일반 채팅의 선택 해제다.
    if (wanted?.size && !checked.length) {
      if (selected.length || [...wanted].some((id) => !current.has(id))) return c.json({ error: '선택한 문장이 변경됐습니다. 다시 선택해 주세요.' }, 409);
      for (const itemId of wanted) checked.push({ itemId, comment: '' });
    }
    if (revision && annotations.length && !checked.length) return c.json({ error: '체크한 문장이 변경됐습니다. 다시 선택해 주세요.' }, 409);
    const ids = checked.map((entry) => entry.itemId);
    const batches = revision ? revisionBatches(record.data, ids) : [];
    if (revision && !batches.length) return c.json({ error: '교정할 내용이 비어 있습니다. 본문을 먼저 작성해 주세요.' }, 400);
    const history = listMessages(resumeId).map((m) => ({ role: m.role, content: m.content }));

    const userMsg = addMessage({
      resumeId,
      role: 'user',
      content: message,
      jobId,
      providerId: providerId ?? null,
      questions: [],
      coverage: [],
      checkedIds: ids,
    });
    running.add(resumeId);
    try {
      let reply: ParsedReply;
      let result: { providerId: string; model: string | null } = { providerId: providerId ?? '', model: model ?? null };
      let excluded = 0;
      if (revision) {
        reply = { message: '', proposals: [], questions: [], coverage: [] };
        for (const batch of batches) {
          const prompt = buildPrompt({ resume: record.data, documentType: record.documentType, job: null, checked, history: [], message, revision: batch });
          const response = await ctx.ai.complete({ system: SYSTEM_PROMPT, prompt, providerId, model, signal: c.req.raw.signal });
          result = response;
          const part = parseReply(response.text, true);
          const allowed = new Set(batch.map((target) => target.id));
          for (const proposal of part.proposals) {
            if (allowed.has(proposal.itemId)) reply.proposals.push(proposal);
            else excluded++;
          }
          reply.questions.push(...part.questions.filter((q) => !q.itemId || allowed.has(q.itemId)));
        }
        reply.questions = reply.questions.slice(0, 3);
      } else {
        let sourceResume: Resume | undefined;
        if (record.documentType !== store.defaultDocumentType()) {
          const source = store
            .listResumes()
            .find((item) => item.id !== resumeId && item.documentType === store.defaultDocumentType() && !item.title.includes('가상 인물'));
          sourceResume = source ? store.getResume(source.id)?.data : undefined;
        }
        const sourceMaterial = careerMaterial(profileGraph(store.path), message, job, sourceResume);
        const prompt = buildPrompt({ resume: record.data, documentType: record.documentType, sourceMaterial, job, checked, history, message });
        const response = await ctx.ai.complete({ system: SYSTEM_PROMPT, prompt, providerId, model });
        result = response;
        reply = parseReply(response.text);
      }
      // 대화와 프로필 전체는 초안 작성에만 참고한다. 다른 항목의 사실을 자동 수락하지 않는다.
      const { accepted, dropped } = checkProposals(record.data, reply.proposals, [], ids, { revision });
      let content = reply.message || (accepted.length ? `수정안 ${accepted.length}건을 표시했습니다.` : '수정할 내용을 찾지 못했습니다.');
      if (revision) {
        const count = batches.flat().length;
        const scope = ids.length ? '체크한 본문' : '문서의 제목과 본문';
        content = `${scope} ${count}곳을 검토해 수정안 ${accepted.length}건을 제안합니다.`;
        if (accepted.length) content += ' 원문과 비교한 뒤 수락한 내용만 반영됩니다.';
      }
      excluded += dropped.length;
      if (excluded) content += `\n\n(제안 ${excluded}건은 원문이나 요청 범위와 맞지 않아 제외했습니다.)`;
      const assistantMsg = addMessage({
        resumeId,
        role: 'assistant',
        content,
        jobId,
        providerId: result.providerId,
        model: result.model,
        questions: reply.questions,
        coverage: job ? reviewCoverage(reply.coverage, record.data, accepted) : [],
        checkedIds: [],
      });

      const now = new Date().toISOString();
      const insert = db.prepare(
        `INSERT INTO ai_proposals (id, resume_id, message_id, item_id, before, after, reason, requirement, evidence, adds_claims, new_numbers, new_terms, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      );
      for (const p of accepted) {
        db.prepare("UPDATE ai_proposals SET status = 'superseded' WHERE resume_id = ? AND item_id = ? AND status = 'pending'").run(resumeId, p.itemId);
        insert.run(
          randomUUID(),
          resumeId,
          assistantMsg.id,
          p.itemId,
          p.before,
          p.after,
          p.reason,
          p.requirement,
          JSON.stringify(p.evidence),
          p.addsClaims ? 1 : 0,
          JSON.stringify(p.newNumbers),
          JSON.stringify(p.newTerms),
          now,
        );
      }
      return c.json({ messages: [userMsg, assistantMsg], proposals: listProposals(resumeId) });
    } catch (e) {
      const err = e as Error;
      const content = err instanceof AiNotConfiguredError ? err.message : `AI 호출에 실패했습니다: ${err.message}`;
      const assistantMsg = addMessage({
        resumeId,
        role: 'assistant',
        content,
        jobId,
        providerId: providerId ?? null,
        questions: [],
        coverage: [],
        checkedIds: [],
      });
      return c.json({ messages: [userMsg, assistantMsg], proposals: listProposals(resumeId), error: content }, err instanceof AiNotConfiguredError ? 409 : 502);
    } finally {
      running.delete(resumeId);
    }
  });

  /** 제안 하나를 이력서에 반영한다. 원문이 그새 바뀌었으면 거절한다. */
  const accept = (proposalId: string, editedText?: string): { ok: true } | { ok: false; status: 400 | 404 | 409; error: string } => {
    const p = getProposal(proposalId);
    if (!p) return { ok: false, status: 404, error: '제안을 찾을 수 없습니다.' };
    if (p.status !== 'pending') return { ok: false, status: 409, error: '이미 처리된 제안입니다.' };
    const record = store.getResume(p.resumeId);
    if (!record) return { ok: false, status: 404, error: '이력서를 찾을 수 없습니다.' };
    const current = chatTargets(record.data, true).get(p.itemId);
    if (!current || current.text !== p.before) {
      setStatus(p.id, 'stale');
      return { ok: false, status: 409, error: '그사이 문장이 바뀌어 이 제안을 적용할 수 없습니다. 다시 요청해 주세요.' };
    }
    const text = (editedText ?? p.after).trim();
    if (!text) return { ok: false, status: 400, error: '빈 문장으로 바꿀 수 없습니다.' };
    if (current.heading && (text.length > 200 || /[\r\n]/.test(text))) return { ok: false, status: 400, error: '제목은 한 줄로 200자 이내로 입력하세요.' };
    if (text.length > 10000) return { ok: false, status: 400, error: '본문은 10,000자 이내로 입력하세요.' };
    store.updateResume(record.id, record.title, replaceItem(record.data, p.itemId, text));
    if (editedText !== undefined && editedText !== p.after) db.prepare('UPDATE ai_proposals SET after = ? WHERE id = ?').run(text, p.id);
    setStatus(p.id, 'accepted');
    store.deleteAnnotation(record.id, p.itemId);
    return { ok: true };
  };

  app.post('/proposals/:id/accept', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { text?: unknown };
    const r = accept(c.req.param('id'), typeof body.text === 'string' ? body.text : undefined);
    if (!r.ok) return c.json({ error: r.error }, r.status);
    const p = getProposal(c.req.param('id'))!;
    ctx.publish?.('document.updated', { id: p.resumeId });
    return c.json({ proposals: listProposals(p.resumeId), resume: store.getResume(p.resumeId) });
  });

  app.post('/proposals/:id/reject', (c) => {
    const p = getProposal(c.req.param('id'));
    if (!p) return c.json({ error: '제안을 찾을 수 없습니다.' }, 404);
    if (p.status === 'pending') setStatus(p.id, 'rejected');
    return c.json({ proposals: listProposals(p.resumeId) });
  });

  /** 근거 확인이 필요 없는 제안(addsClaims=false)만 한 번에 수락한다. */
  app.post('/resumes/:id/proposals/accept-safe', (c) => {
    const resumeId = c.req.param('id');
    const pending = listProposals(resumeId).filter((p) => p.status === 'pending' && !p.addsClaims);
    let acceptedCount = 0;
    for (const p of pending) if (accept(p.id).ok) acceptedCount++;
    if (acceptedCount) ctx.publish?.('document.updated', { id: resumeId });
    return c.json({ accepted: acceptedCount, proposals: listProposals(resumeId), resume: store.getResume(resumeId) });
  });

  app.post('/resumes/:id/proposals/reject-all', (c) => {
    const resumeId = c.req.param('id');
    db.prepare("UPDATE ai_proposals SET status = 'rejected' WHERE resume_id = ? AND status = 'pending'").run(resumeId);
    return c.json({ proposals: listProposals(resumeId) });
  });

  return app;
}

export const aiModule: FeatureModule = {
  name: 'ai',
  migrate,
  routes: createAiRoutes,
};
