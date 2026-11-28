// 단어 단위 비교. 제안 미리보기에서 바뀐 부분만 칠하는 데 쓴다.

export type DiffPart = { kind: 'same' | 'del' | 'ins'; text: string };

function tokenize(s: string): string[] {
  // 공백, 문장 부호, 한글 조사 경계를 나눠 바뀐 부분만 작게 칠한다.
  return s.match(/\s+|[,.·()[\]/:;→~+]|[^\s,.·()[\]/:;→~+]+/g) ?? [];
}

export function wordDiff(before: string, after: string): DiffPart[] {
  const a = tokenize(before);
  const b = tokenize(after);
  // 너무 길면 통째로 바꾼 것으로 보여 준다.
  if (a.length * b.length > 40_000)
    return [
      { kind: 'del', text: before },
      { kind: 'ins', text: after },
    ];
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: DiffPart[] = [];
  const push = (kind: DiffPart['kind'], text: string) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push('same', a[i]!);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) push('del', a[i++]!);
    else push('ins', b[j++]!);
  }
  while (i < a.length) push('del', a[i++]!);
  while (j < b.length) push('ins', b[j++]!);
  // 공통 부분이 너무 적으면 통째로 보여 주는 편이 읽기 쉽다.
  const same = out.filter((p) => p.kind === 'same' && p.text.trim()).reduce((n, p) => n + p.text.length, 0);
  if (same < Math.min(before.length, after.length) * 0.3)
    return [
      { kind: 'del', text: before },
      { kind: 'ins', text: after },
    ];
  return out;
}
