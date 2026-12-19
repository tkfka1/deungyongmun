import { z } from 'zod';
import { CAREER_KINDS } from '../../shared/career.js';
import { interviewLabels, interviewTopics, type InterviewPrompts } from '../../shared/careerInterview.js';
import type { AiService } from '../ai/types.js';
import { extractJsonObject } from '../profile/importer.js';

const field = z.enum(Object.keys(interviewLabels) as (keyof typeof interviewLabels)[]).exclude(['source']);
export const interviewInput = z.strictObject({
  kind: z.enum(Object.keys(CAREER_KINDS) as (keyof typeof CAREER_KINDS)[]),
  topic: z.enum(interviewTopics),
  fields: z
    .array(field)
    .min(1)
    .max(field.options.length)
    .refine((keys) => new Set(keys).size === keys.length),
});

const question = z
  .string()
  .trim()
  .min(6)
  .max(120)
  .regex(/^[가-힣A-Za-z0-9 ,()·]+[요까]\?$/)
  .refine((text) => !/비밀|이메일|성명|이름|연락|전화|주소|번호|개인정보|계정|비번|토큰|키 값|링크|URL|인증|패스워드/i.test(text));

export async function interviewPrompts(ai: AiService, input: z.infer<typeof interviewInput>, signal: AbortSignal): Promise<InterviewPrompts> {
  try {
    const result = await ai.complete({
      system:
        '이력서 경력 인터뷰입니다. 분류와 주제에 맞춰 각 항목을 구체화하는 한국어 존댓말 질문을 한 문장씩 만드세요. 각 질문은 물음표로 끝납니다. 수치나 경험을 전제하지 마세요. 개인정보와 기밀을 묻지 마세요. 요청한 키만 사용한 JSON 객체로 답하세요. 예시 {"role":"팀에서 직접 책임진 일은 무엇인가요?"}',
      prompt: JSON.stringify({
        kind: CAREER_KINDS[input.kind],
        topic: input.topic,
        fields: Object.fromEntries(input.fields.map((key) => [key, interviewLabels[key]])),
      }),
      timeoutMs: 20_000,
      signal,
    });
    const parsed = z.partialRecord(field, question).safeParse(extractJsonObject(result.text));
    if (!parsed.success) return {};
    return Object.fromEntries(input.fields.filter((key) => parsed.data[key]).map((key) => [key, parsed.data[key]]));
  } catch {
    return {};
  }
}
