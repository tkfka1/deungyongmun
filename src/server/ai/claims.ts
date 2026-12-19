// 수치의 표기만 정규화한다. 서로 다른 단위를 환산해 추정하거나 별개 수치를 조합하지 않는다.
const date =
  /(?<!\d)((?:19|20)\d{2})[ \t]*(?:[./-]|년)[ \t]*(0?[1-9]|1[0-2])(?!\d)(?:[ \t]*(?:[./-]|월(?=[ \t]*\d{1,2}[ \t]*일))[ \t]*(0?[1-9]|[12]\d|3[01])(?!\d)(?:[ \t]*일)?|[ \t]*월)?/;
const quantity = /(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/;
const unit =
  /%[pP]|퍼센트포인트|퍼센트|%|개월|년|월|주일|주(?!도|문)|일|시간|분기|분|밀리초|초|명|건|회(?!사)|개사|개국|개소|개(?!발|선)|곳|대|종|팀|사람|인(?!프라|증)|배(?!포)|줄|점|원|달러|위|급|차|단계|층|페이지|(?:ms|sec|s|min|hr|h|[KMGTP]i?B|[KMG]?[bB]ps|[tT][pP][sS]|[rR][pP][sS]|[qQ][pP][sS]|x)(?![A-Za-z])/;
const frequency = /(?:^|[^\p{L}\p{N}])((?:초당|분당|시간당|하루|매일|매주|매월|매년|[일주월연](?:간|당)?)(?:[ \t]*평균)?)[ \t]*$/u;
const token = new RegExp(
  `${date.source}|((?<!\\d)[+−-])?(${quantity.source})(?:[ \\t]*([천만억]|조(?!회|직|건))(?:[ \\t]*(${unit.source}))?|[ \\t]*(${unit.source}))?`,
  'gu',
);
const powers: Record<string, number> = { 천: 3, 만: 4, 억: 8, 조: 12 };
const aliases: Record<string, string> = {
  퍼센트: '%',
  퍼센트포인트: '%p',
  '%P': '%p',
  밀리초: 'ms',
  sec: '초',
  s: '초',
  min: '분',
  hr: '시간',
  h: '시간',
  x: '배',
  인: '명',
  사람: '명',
};

function magnitude(value: string, power: number): string {
  const [integer, fraction = ''] = value.split('.');
  const whole = (integer + fraction.slice(0, power).padEnd(power, '0')).replace(/^0+(?=\d)/, '');
  const rest = fraction.slice(power).replace(/0+$/, '');
  return rest ? `${whole}.${rest}` : whole;
}

function* claims(text: string) {
  const normalized = text.normalize('NFKC');
  for (const match of normalized.matchAll(token)) {
    const [raw, year, month, day, sign = '', number, scale, scaledUnit, simpleUnit] = match;
    if (year) {
      const prefix = `${year}.${month.padStart(2, '0')}`;
      yield { raw, key: day ? `${prefix}.${day.padStart(2, '0')}` : prefix, prefix };
      continue;
    }
    const suffix = scaledUnit || simpleUnit || '';
    const period = frequency.exec(normalized.slice(Math.max(0, match.index - 16), match.index))?.[1];
    const value = number.replaceAll(',', '');
    const amount = suffix || scale ? magnitude(value, powers[scale] ?? 0) : value;
    const key = `${sign === '−' ? '-' : sign}${amount}${aliases[suffix] ?? suffix}`;
    yield period ? { raw: `${period} ${raw}`, key: `${period.replace(/[ \t]/g, '')}:${key}` } : { raw, key };
  }
}

/** 대조할 항목의 근거에 없는 수치(단위 포함)와 날짜를 원래 표기로 돌려준다. */
export function unsupportedClaims(text: string, source: string): string[] {
  const known = new Set<string>();
  for (const claim of claims(source)) {
    known.add(claim.key);
    if (claim.prefix) known.add(claim.prefix); // 취득일을 월 단위로 요약할 수 있다.
  }
  const missing = new Set<string>();
  for (const claim of claims(text)) if (!known.has(claim.key)) missing.add(claim.raw);
  return [...missing];
}
