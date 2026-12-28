import type { CareerPeriod, SavedCareerItem } from './career.js';

/** 입력한 정밀도 그대로 YYYY, YYYY-MM, YYYY-MM-DD 형식과 실제 달력 날짜를 검사한다. */
export function isCareerDate(date: string): boolean {
  if (!/^[1-9]\d{3}(?:-\d{2}(?:-\d{2})?)?$/.test(date)) return false;
  const [year, month = 1, day = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toISOString().startsWith(date);
}

// 텍스트의 첫 날짜만 읽는다. 본문 중 버전 번호나 다른 프로젝트의 연도는 기간으로 추정하지 않는다.
function leadingDate(text: string) {
  const match = /^(19\d{2}|20\d{2})(?:[./-](\d{1,2})(?!\d)(?:[./-](\d{1,2})(?!\d))?|년(?:\s*(\d{1,2})월(?:\s*(\d{1,2})일)?)?)?/.exec(text);
  if (!match) return;
  const rest = text.slice(match[0].length);
  if (/^[./]\d|^-(?!\d{4})\d|^\d/.test(rest) || !/^(?:$|[\s.,·~–—-]|부터|까지)/.test(rest)) return;
  const [, year, month, day, koreanMonth, koreanDay] = match;
  const date = [year, month ?? koreanMonth, day ?? koreanDay]
    .filter(Boolean)
    .map((part) => part.padStart(2, '0'))
    .join('-');
  if (isCareerDate(date)) return { date, rest };
}

function markedDate(text: string, marker: RegExp): string {
  const match = marker.exec(text);
  return match ? (leadingDate(text.slice(match.index + match[0].length).replace(/^\s*[:：]?\s*/, ''))?.date ?? '') : '';
}

/** 직접 지정한 기간을 우선하며, 예전 기록은 화면에 표시할 때만 날짜를 읽는다. */
export function careerPeriod(item: SavedCareerItem): CareerPeriod | undefined {
  if (item.period) return item.period;
  const text = item.detail.normalize('NFKC').trim();
  const lead = leadingDate(text.replace(/^(?:근무|재직|수행|참여|활동)\s*기간\s*:?\s*/, ''));
  let start = lead?.date ?? '';
  let end = '';
  const range = lead?.rest.match(/^\s*(?:[~–—-]|부터)\s*(.*)/);
  const ongoing = range
    ? /^(?:현재|재직\s*중|진행\s*중|재학\s*중|present|now)(?:까지)?(?:$|[\s.,·])/i.test(range[1])
    : /^\s*(?:재직|진행|재학)\s*중(?:$|[\s.,·])/.test(lead?.rest ?? '');
  if (range && !ongoing) end = leadingDate(range[1])?.date ?? '';

  if (item.kind === 'certifications') {
    start ||= markedDate(text, /취득일|발급일/);
    end ||= markedDate(text, /만료일|유효\s*기한/);
  } else if (item.kind === 'experience') {
    start ||= markedDate(text, /입사일/);
    end ||= markedDate(text, /퇴사일/);
  } else if (item.kind === 'education') {
    start ||= markedDate(text, /입학일/);
    end ||= markedDate(text, /졸업일/);
  }
  if (!start && !end) return;
  // 연·월만 있는 표현에 임의의 일자를 채워 역순이라고 판단하지 않는다.
  if (start.slice(0, end.length) > end.slice(0, start.length)) return;
  return { start, end: ongoing ? '' : end, ongoing };
}

export function periodLabel(period: CareerPeriod): string {
  const start = period.start.replaceAll('-', '.');
  const end = period.ongoing ? '현재' : period.end.replaceAll('-', '.');
  if (!start) return end && !period.ongoing ? `${end}까지` : end;
  return end && end !== start ? `${start} ~ ${end}` : start;
}

function monthIndex(date: string): number {
  if (date.length < 7 || !isCareerDate(date)) return Number.NaN;
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
}

/** 경력 분류의 실제 달 수. 입·퇴사 월과 인턴을 포함하며, 겹치는 달과 미래의 달은 더하지 않는다. */
export function employmentMonths(items: SavedCareerItem[], today: string): number {
  const now = monthIndex(today);
  const spans: [number, number][] = [];
  for (const item of items) {
    if (item.kind !== 'experience') continue;
    const period = careerPeriod(item);
    if (!period || period.start > today) continue;
    const start = monthIndex(period.start);
    const end = period.ongoing ? now : Math.min(monthIndex(period.end), now);
    if (start <= end) spans.push([start, end]);
  }
  let total = 0;
  let through = 0;
  for (const [start, end] of spans.sort(([a], [b]) => a - b)) {
    total += Math.max(0, end - Math.max(start - 1, through));
    through = Math.max(through, end);
  }
  return total;
}

export function renewal(end: string, today: string) {
  if (!end) return '';
  // 연도나 월까지만 아는 경우 그 기간의 마지막 날을 기준으로 확인을 안내한다.
  const [year, month, day] = end.split('-').map(Number);
  const last = day ? Date.parse(end) : Date.UTC(year!, month ?? 12, 0);
  const days = (last - Date.parse(today)) / 86_400_000;
  return days < 0 ? '만료일 경과' : days <= 90 ? '90일 이내 만료' : '';
}
