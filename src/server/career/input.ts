import { z } from 'zod';
import { isCareerDate } from '../../shared/careerDates.js';
import type { CareerGraph, CareerItemPayload } from '../../shared/career.js';

export const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
const careerDate = z.string().refine((date) => date === '' || isCareerDate(date));
const period = z.strictObject({ start: careerDate, end: careerDate, ongoing: z.boolean() }).refine(({ start, end, ongoing }) => {
  if (!end) return true;
  // 연도와 월처럼 정밀도가 다른 날짜는 양쪽 모두에서 확인되는 부분만 비교한다.
  return !ongoing && start.slice(0, end.length) <= end.slice(0, start.length);
});
export const itemInput = z.object({
  name: z.string().trim().min(1).max(120),
  categoryId: z.string().trim().min(1).max(64),
  comment: z.string().trim().max(4000),
  detail: z.string().trim().max(8000).nullish(),
  period: period.nullish(),
  links: z
    .array(z.strictObject({ to: z.string().min(1).max(64), label: z.string().trim().min(1).max(80) }))
    .max(200)
    .optional(),
});

export function checkItem(current: CareerGraph, id: string | undefined, { categoryId, name, links }: Pick<CareerItemPayload, 'categoryId' | 'name' | 'links'>) {
  if (id && !current.items.some((item) => item.id === id)) return { error: '경력 기록을 찾을 수 없습니다.', status: 404 } as const;
  if (!current.categories.some((category) => category.id === categoryId)) return { error: '분류를 찾을 수 없습니다.', status: 404 } as const;
  if (current.items.some((item) => item.id !== id && item.categoryId === categoryId && normalize(item.name) === normalize(name))) {
    return { error: '이 분류에 같은 이름의 경력 기록이 있습니다.', status: 409 } as const;
  }
  if (links) {
    const targets = new Set(current.items.map((item) => item.id));
    if (links.some(({ to }) => to === id || !targets.has(to))) return { error: '같은 프로필의 다른 기록을 연결해 주세요.', status: 400 } as const;
    if (new Set(links.map(({ to, label }) => `${to}:${normalize(label)}`)).size !== links.length) {
      return { error: '같은 기록에 동일한 관계가 두 번 들어갔습니다.', status: 400 } as const;
    }
  }
}
