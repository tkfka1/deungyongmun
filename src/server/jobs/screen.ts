import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { JobPosting } from '../../shared/job.js';
import type { Store } from '../db.js';
import { agentComparison } from './insights.js';
import { postingBody, postingDeadline } from './posting.js';
import type { JobsRepo } from './repo.js';

const text = (max: number) => z.string().trim().min(1).max(max);

// 후보 검토와 실제 등록에서 동일한 입력 규칙을 쓴다. 주소는 중복 확인에만 사용한다.
export const postingInput = z.strictObject({
  company: text(200),
  title: text(300),
  description: text(50000).optional(),
  url: text(2000)
    .refine((raw) => {
      if (!URL.canParse(raw)) return false;
      const url = new URL(raw);
      return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password;
    }, '로그인 정보가 없는 HTTP 또는 HTTPS 주소를 입력해 주세요.')
    .optional(),
  location: text(200).nullish(),
  experience: text(200).nullish(),
});

const screenInput = postingInput.extend({
  description: z.string().trim().max(50000).optional(),
  deadline: z.iso.date().optional().describe('원문에서 확인한 마감일(YYYY-MM-DD). 모르면 생략합니다.'),
});

function screen(store: Store, jobs: JobsRepo, input: z.infer<typeof screenInput>, now: Date) {
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const wantedId = input.url?.match(/^https:\/\/www\.wanted\.co\.kr\/wd\/(\d+)$/)?.[1];
  const job: JobPosting = {
    // 저장된 공고의 기존 분류를 후보 본문에 적용하지 않는다.
    id: '',
    source: wantedId ? 'wanted' : 'manual',
    sourceId: wantedId ?? null,
    company: input.company,
    title: input.title,
    description: postingBody(input.description ?? ''),
    url: input.url ?? null,
    location: input.location ?? null,
    experience: input.experience ?? null,
    fitScore: null,
    status: 'new',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  const existing = (wantedId ? jobs.findBySource('wanted', wantedId) : null) ?? jobs.findDuplicate(job);
  const fromBody = postingDeadline(job.description);
  const conflict = input.deadline && fromBody && input.deadline !== fromBody;
  const deadline = conflict ? null : (input.deadline ?? fromBody);
  const deadlineStatus = !deadline ? 'unverified' : deadline < today ? 'expired' : 'not_passed';
  const gaps: string[] = [];
  if (!job.url) gaps.push('원문 링크를 확인하세요.');
  if (conflict) gaps.push('입력한 마감일과 본문의 날짜가 다릅니다. 원문을 확인하세요.');
  else if (!deadline) gaps.push('마감일이 불명확합니다. 현재 모집 중인지 원문에서 확인하세요.');

  const analysis = agentComparison(store, jobs, job, now);
  // 목록 정보나 마감일 조각만 남으면 제목에 포함된 기술로 일치율을 만들지 않는다.
  const hasBody = analysis.lines.some(
    ({ text }) =>
      text !== job.title &&
      text !== job.company &&
      /\p{L}/u.test(text) &&
      !/^(?:(?:접수|지원)\s*(?:기한|기간|마감)|마감|상시\s*채용|채용\s*시\s*마감)/u.test(text),
  );
  const comparison = hasBody
    ? analysis.match()
    : {
        score: null,
        level: 'unknown',
        matched: [],
        missing: [],
        summary: job.description ? '본문에 비교할 업무나 자격 요건이 부족합니다.' : '공고 본문을 추가해 주세요.',
      };
  if (comparison.score === null) gaps.push(comparison.summary);
  else if (comparison.matched.length + comparison.missing.length === 1) gaps.push('비교한 요건이 하나뿐입니다. 업무와 자격 요건을 더 확인하세요.');
  return {
    duplicate: existing ? { id: existing.id, status: existing.status } : null,
    deadline,
    deadlineStatus,
    gaps,
    source: 'local',
    ...comparison,
  };
}

export function registerScreenTool(server: McpServer, { store, jobs }: { store: Store; jobs: JobsRepo }) {
  server.registerTool(
    'screen_job',
    {
      description:
        '등록 전에 후보 공고와 현재 프로필을 비교합니다. 중복 공고와 마감일, 일치하는 요건, 근거가 부족한 요건을 확인하세요. URL을 열거나 저장하지 않습니다. not_passed는 날짜가 지나지 않았다는 뜻으로, 모집 여부는 원문에서 확인하세요. 일치율로 합격 가능성을 단정하지 마세요.',
      inputSchema: screenInput,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    (input) => {
      try {
        return { content: [{ type: 'text', text: JSON.stringify(screen(store, jobs, input, new Date())) }] };
      } catch {
        return { isError: true, content: [{ type: 'text', text: '공고와 현재 프로필을 비교하지 못했습니다. 다시 시도해 주세요.' }] };
      }
    },
  );
}
