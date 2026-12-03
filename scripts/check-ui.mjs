// 화면 코드가 登龍門 디자인 규칙을 지키는지 검사한다 (npm run check:ui, CI에서 실행).
// - 색, 그라데이션, 글꼴은 src/web/theme.css에서만 토큰(--dym-*, --hk-*)으로 정한다.
//   다른 파일은 var(--dym-*) 또는 var(--hk-*)만 쓴다: #hex, rgb(), oklch(), gradient() 직접 입력 금지
// - 화면 문구와 아이콘에 이모지 금지 (SVG 아이콘을 쓴다)
// - window.confirm / prompt / alert 금지 (ui/dialogs.tsx의 대화상자를 쓴다)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const webDir = join(root, 'src', 'web');

const RULES = [
  {
    id: 'raw-color',
    re: /#[0-9a-fA-F]{3,8}\b(?![-\w/])|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/g,
    msg: '색을 직접 쓰지 말고 var(--hk-color-*) 토큰을 쓰세요.',
  },
  { id: 'gradient', re: /\b(?:linear|radial|conic)-gradient\(/g, msg: '그라데이션은 theme.css에 토큰(--dym-*)으로 정하고 var()로 쓰세요.' },
  {
    id: 'font-family',
    re: /font-family\s*:(?!\s*var\(--(?:hk|dym)-)/g,
    msg: '글꼴은 var(--dym-brand-font), var(--hk-font-family-*) 또는 font: var(--hk-text-*)로 지정하세요.',
  },
  { id: 'emoji', re: /\p{Extended_Pictographic}/gu, msg: '이모지 대신 ui/Icon.tsx의 SVG 아이콘을 쓰세요.' },
  {
    id: 'native-dialog',
    re: /\bwindow\.(?:confirm|prompt|alert)\s*\(|(?<![\w.])(?:confirm|prompt|alert)\s*\(\s*['"`]/g,
    msg: 'ui/dialogs.tsx의 useDialogs()를 쓰세요.',
  },
];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return walk(p);
    return /\.(tsx?|css)$/.test(name) ? [p] : [];
  });
}

// 디자인 토큰을 정하는 파일. 색, 그라데이션, 글꼴 값은 여기에만 쓴다.
const TOKEN_FILE = join(webDir, 'theme.css');
const TOKEN_RULES = new Set(['raw-color', 'gradient', 'font-family']);

const problems = [];
for (const file of walk(webDir)) {
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (/check-ui:\s*ignore/.test(line)) return;
    const code = line.replace(/^\s*(\/\/|\/?\*).*$/, ''); // 주석 줄은 건너뛴다
    for (const rule of RULES) {
      if (file === TOKEN_FILE && TOKEN_RULES.has(rule.id)) continue;
      rule.re.lastIndex = 0;
      const m = rule.re.exec(code);
      if (m) problems.push(`${relative(root, file)}:${i + 1}:${m.index + 1}  [${rule.id}] ${rule.msg}\n    ${line.trim().slice(0, 140)}`);
    }
  });
}

if (problems.length) {
  console.error(`hkaiservice 규칙 위반 ${problems.length}건\n\n${problems.join('\n\n')}\n`);
  console.error('예외가 꼭 필요하면 그 줄 끝에 // check-ui: ignore 와 이유를 적어 주세요.');
  process.exit(1);
}
console.log('check-ui: 위반 없음');
