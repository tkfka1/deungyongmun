import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { TEMPLATES, collectItems, validateResume, type Resume, type ResumeRecord } from '../shared/resume.js';
import type { Store } from './db.js';
import type { JobsRepo } from './jobs/repo.js';
import { savedProfile } from './onboarding/index.js';
import { SECTION_KINDS } from './profile/importer.js';

const id = z.string().trim().min(1).max(128);
const text = (size: number) => z.string().trim().max(size);
const sentence = z.strictObject({ id: id.optional(), text: text(8000).min(1) });
const connection = z.strictObject({ from: text(300).min(1), label: text(300).min(1), to: text(300).min(1) });
const entry = z.strictObject({
  id: id.optional(),
  title: text(500),
  subtitle: text(500).optional(),
  period: text(200).optional(),
  text: sentence.optional(),
  bullets: z.array(sentence).max(100).default([]),
  connections: z.array(connection).max(16).optional(),
});
const section = z.strictObject({
  id: id.optional(),
  kind: z.enum(SECTION_KINDS),
  title: text(200).min(1),
  entries: z.array(entry).min(1).max(100),
});
export const resumeInput = z.strictObject({
  id: id.optional(),
  expectedUpdatedAt: text(64).min(1).optional(),
  jobId: id.optional(),
  documentType: text(100).min(1).optional(),
  title: text(200).min(1),
  data: z.strictObject({
    version: z.literal(1),
    template: z.enum(TEMPLATES.map((t) => t.id)).optional(),
    basics: z
      .strictObject({
        name: text(100),
        headline: text(200).optional(),
        phone: text(50).optional(),
        email: text(200).optional(),
        links: z.array(text(300)).max(10),
      })
      .optional(),
    sections: z.array(section).min(1).max(50),
  }),
});

export function resumeFormat(store: Store) {
  return {
    documentTypes: store.documentTypes(),
    defaultDocumentType: store.defaultDocumentType(),
    templates: TEMPLATES,
    sectionKinds: SECTION_KINDS,
    example: {
      title: '서비스 개발자 지원 이력서',
      data: {
        version: 1,
        template: 'classic',
        sections: [
          {
            kind: 'experience',
            title: '경력',
            entries: [
              {
                title: '예시 회사',
                subtitle: '개발자',
                period: '2024.01 – 2025.06',
                text: { text: '결제 서비스의 백엔드 개발을 맡았습니다.' },
                bullets: [{ text: '결제 API의 오류 재현 절차를 정리하고 회귀 테스트를 추가했습니다.' }],
              },
            ],
          },
        ],
      },
    },
    instructions: [
      '실제 공고와 get_career에서 확인한 사실만 씁니다. 예시 내용은 저장하지 않습니다.',
      'save_resume에 제목과 data 전체를 보냅니다. basics는 생략하면 기존 문서 또는 현재 프로필의 기본 정보를 사용합니다.',
      '새 항목의 id는 자동으로 붙습니다. 수정 시 get_resume에서 받은 문서 id, updatedAt을 expectedUpdatedAt으로 보내고 기존 섹션과 문장 id를 유지합니다.',
      '새 맞춤 문서는 문서 id 없이 jobId를 지정합니다. 기존 대표 이력서와 제출용 PDF는 보존합니다. 실제 지원은 하지 않습니다.',
    ],
  };
}

type Input = z.infer<typeof resumeInput>;

function materialize(store: Store, { data }: Input, current: ResumeRecord | null): Resume {
  const withId = <T extends { id?: string }>(item: T) => ({ ...item, id: item.id ?? randomUUID() });
  return {
    version: 1,
    basics: data.basics ?? current?.data.basics ?? savedProfile(store.db) ?? { name: '', links: [] },
    template: data.template ?? current?.data.template,
    sections: data.sections.map((s) => ({
      ...withId(s),
      entries: s.entries.map((e) => ({
        ...withId(e),
        text: e.text && withId(e.text),
        bullets: e.bullets.map(withId),
      })),
    })),
  };
}

function checkDocument(store: Store, data: Resume, current: ResumeRecord | null) {
  const issue = validateResume(data);
  if (issue) return issue;
  const ids = new Set(collectItems(data).keys());
  if (current) {
    const previous = collectItems(current.data);
    if (store.listAnnotations(current.id).some(({ itemId }) => previous.has(itemId) && !ids.has(itemId))) {
      return '메모가 있는 문장을 찾을 수 없습니다. get_resume으로 원래 문장 id를 확인해 주세요.';
    }
  }
  for (const section of data.sections) {
    for (const item of [section, ...section.entries]) {
      if (ids.has(item.id)) return '섹션, 항목, 문장의 id는 모두 달라야 합니다.';
      ids.add(item.id);
    }
    if (section.entries.some((e) => !e.title && !e.text && !e.bullets.length)) return '제목이나 본문이 있는 항목을 입력해 주세요.';
  }
}

function save(store: Store, jobs: JobsRepo, input: Input) {
  const { id, jobId, expectedUpdatedAt, title } = input;
  const current = id ? store.getResume(id) : null;
  if (id && !current) return { error: '이력서를 찾을 수 없습니다.' };
  if (current?.updatedAt !== expectedUpdatedAt)
    return { error: '수정하려면 get_resume으로 최신 문서를 확인하고 updatedAt을 expectedUpdatedAt으로 보내 주세요.' };
  if (jobId && !jobs.get(jobId)) return { error: '공고를 찾을 수 없습니다.' };
  if (jobId && current && !jobs.jobTargetForDocument(current.id, jobId))
    return { error: '해당 공고에 연결되지 않은 문서입니다. 새 맞춤 이력서는 문서 id를 빼고 저장해 주세요.' };
  if (current && jobs.linkedToMultipleJobs(current.id)) return { error: '여러 공고가 공유하는 문서입니다. 문서 id를 빼고 새 맞춤 이력서를 저장해 주세요.' };
  const documentType = input.documentType ?? current?.documentType ?? store.defaultDocumentType();
  if (!store.documentTypes().includes(documentType)) return { error: 'get_resume_format의 documentTypes에서 문서 종류를 선택해 주세요.' };
  const data = materialize(store, input, current);
  const error = checkDocument(store, data, current);
  if (error) return { error };
  const record = current ? store.updateResume(current.id, title, data, documentType)! : store.createResume(title, data, documentType);
  if (jobId && !current) {
    if (documentType === store.defaultDocumentType() && !jobs.resumeForJob(jobId)) jobs.linkResume(jobId, record.id);
    else jobs.attachDocument(jobId, record.id);
  }
  const target = jobId ?? jobs.jobTargetForDocument(record.id);
  return {
    id: record.id,
    created: !current,
    title,
    documentType,
    updatedAt: record.updatedAt,
    jobId: target,
    primary: !!target && jobs.resumeForJob(target) === record.id,
    hasSubmissionPdf: store.hasSubmissionPdf(record.id),
  };
}

// 문서의 갱신 시각 확인부터 공고 연결과 지원 기록의 버전 생성까지 같은 트랜잭션에서 처리한다.
export function saveAgentResume(store: Store, jobs: JobsRepo, input: Input) {
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const result = save(store, jobs, input);
    store.db.exec(result.error ? 'ROLLBACK' : 'COMMIT');
    return result;
  } catch (error) {
    store.db.exec('ROLLBACK');
    throw error;
  }
}
