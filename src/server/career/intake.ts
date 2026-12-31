import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { SavedCareerItem } from '../../shared/career.js';
import { intakeTopics, type CareerIntake, type IntakeTopic } from '../../shared/careerIntake.js';
import type { Store } from '../db.js';
import { profileGraph } from './graph.js';

const key = 'career.intake';
const line = z
  .string()
  .regex(/^[^\p{Cc}\u2028\u2029]*$/u)
  .trim()
  .max(100);
const answers = z.strictObject({
  role: line,
  location: line,
  level: z.enum(['', 'entry', 'experienced']),
  skipped: z.array(z.enum(intakeTopics)).max(intakeTopics.length),
});
const stored = answers.extend({ version: z.string().uuid() });
type Answers = z.infer<typeof answers>;
export const intakeInput = z.strictObject({
  expectedRevision: z.string().trim().min(1).max(64),
  ...answers.partial().shape,
});

const questions: Record<IntakeTopic, string> = {
  role: '어떤 직무로 지원하고 싶으세요?',
  location: '어느 지역에서 일하고 싶으세요?',
  level: '신입으로 지원하시나요, 경력직으로 지원하시나요?',
  experience: '가장 최근에 어느 회사에서 어떤 일을 하셨나요?',
  projects: '직접 참여한 프로젝트 중 하나를 소개해 주시겠어요?',
  skills: '업무나 프로젝트에서 직접 사용한 기술은 무엇인가요?',
  education: '어떤 학교나 교육 과정에서 무엇을 공부하셨나요?',
  certifications: '지원할 직무와 관련해 취득한 자격증이 있나요?',
};

function nextQuestion(state: Answers, items: SavedCareerItem[]): CareerIntake['next'] {
  for (const topic of intakeTopics) {
    if (state.skipped.includes(topic)) continue;
    if (topic === 'role' || topic === 'location' || topic === 'level') {
      if (state[topic] || (topic === 'level' && items.some((item) => item.kind === 'experience'))) continue;
      return { topic, question: questions[topic] };
    }
    if (topic === 'experience' && state.level === 'entry') continue;
    const records = items.filter((item) => item.kind === topic);
    if (!records.length) return { topic, question: questions[topic] };
    if (topic !== 'experience' && topic !== 'projects') continue;
    const missing = records.find((item) => !item.detail.trim());
    if (!missing) continue;
    const question =
      topic === 'experience' ? '이 회사에서 어떤 업무를 맡았고 그 결과 무엇이 달라졌나요?' : '이 프로젝트에서 직접 맡은 일과 그 결과는 무엇인가요?';
    return { topic, question, itemId: missing.id };
  }
  return null;
}

function readAnswers({ db }: Store): Answers & { version: string } {
  const row =
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='app_settings'").get() &&
    db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
  if (!row) return { role: '', location: '', level: '', skipped: [], version: '' };
  try {
    return stored.parse(JSON.parse(String(row.value)));
  } catch {
    throw new Error('저장된 경력 인터뷰를 읽을 수 없습니다.');
  }
}

function view(store: Store, { version, ...fields }: Answers & { version: string }, items: SavedCareerItem[]): CareerIntake {
  const next = nextQuestion(fields, items);
  // 웹과 MCP가 같은 질문에 답하고 있는지 확인한다. 코멘트나 메모 원문은 버전 계산에도 쓰지 않는다.
  const revision = createHash('sha256')
    .update(JSON.stringify([store.path, version, next]))
    .digest('hex');
  return { ...fields, revision, next };
}

export function getIntake(store: Store): CareerIntake {
  return view(store, readAnswers(store), profileGraph(store.path).items);
}

export function updateIntake(store: Store, input: unknown): CareerIntake | { error: string; status: 400 | 409 } {
  const parsed = intakeInput.safeParse(input);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    if (field === 'role' || field === 'location') return { error: '직무와 근무 지역은 각각 한 줄에 100자 이내로 입력해 주세요.', status: 400 };
    return { error: '인터뷰 입력 항목을 확인해 주세요.', status: 400 };
  }
  const { expectedRevision, role, location, level, skipped } = parsed.data;
  if (role === undefined && location === undefined && level === undefined && skipped === undefined) {
    return { error: '저장할 답변이나 건너뛸 항목을 입력해 주세요.', status: 400 };
  }
  if (skipped && skipped.length !== new Set(skipped).size) return { error: '건너뛸 항목이 중복되었습니다.', status: 400 };

  const { db } = store;
  db.exec('BEGIN IMMEDIATE');
  try {
    const items = profileGraph(store.path).items;
    const current = readAnswers(store);
    if (view(store, current, items).revision !== expectedRevision) {
      db.exec('ROLLBACK');
      return { error: '인터뷰 내용이 바뀌었습니다. 최신 질문을 다시 확인해 주세요.', status: 409 };
    }
    const updated = {
      role: role ?? current.role,
      location: location ?? current.location,
      level: level ?? current.level,
      skipped: skipped ?? current.skipped,
      version: randomUUID(),
    };
    db.exec('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    db.prepare('INSERT INTO app_settings (key,value) VALUES (?,?) ON CONFLICT (key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(updated));
    const result = view(store, updated, items);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
