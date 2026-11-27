// 이력서 → HTML 문서.
// 화면 미리보기와 PDF가 같은 함수를 쓴다. 그래서 화면에서 본 모양이 그대로 PDF가 된다.
import type { Entry, Resume, Section } from './resume.js';

export interface RenderOptions {
  /** 폰트 CSS가 있는 경로. 미리보기는 '/fonts/', PDF는 내부 주소를 쓴다. */
  fontBase: string;
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ESCAPES[ch]!);
}

const STYLE = `
@page { size: A4; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: 'Noto Sans KR', sans-serif; color: #111827; background: #fff;
  font-size: 10pt; line-height: 1.6; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.page { width: 210mm; min-height: 297mm; padding: 16mm 17mm; }
h1 { margin: 0; font-size: 20pt; font-weight: 700; letter-spacing: -0.02em; }
.headline { margin-top: 2pt; font-size: 10.5pt; color: #374151; }
.contact { margin-top: 4pt; font-size: 9pt; color: #6b7280; }
.contact span + span::before { content: ' · '; }
section { margin-top: 14pt; }
h2 { margin: 0 0 6pt; padding-bottom: 2pt; font-size: 11pt; font-weight: 700; border-bottom: 1.5pt solid #111827; }
.entry { margin-top: 6pt; break-inside: avoid; }
.entry-head { display: flex; justify-content: space-between; gap: 12pt; }
.entry-title { font-weight: 700; }
.entry-sub { font-weight: 400; color: #374151; }
.entry-sub::before { content: ' · '; }
.period { color: #6b7280; font-size: 9pt; white-space: nowrap; }
ul { margin: 2pt 0 0; padding-left: 12pt; }
li { margin: 1pt 0; }
p { margin: 2pt 0 0; }
`;

function renderEntry(entry: Entry): string {
  const head =
    entry.title || entry.period
      ? `<div class="entry-head"><div><span class="entry-title">${escapeHtml(entry.title)}</span>${
          entry.subtitle ? `<span class="entry-sub">${escapeHtml(entry.subtitle)}</span>` : ''
        }</div>${entry.period ? `<div class="period">${escapeHtml(entry.period)}</div>` : ''}</div>`
      : '';
  const text = entry.text ? `<p data-item="${escapeHtml(entry.text.id)}">${escapeHtml(entry.text.text)}</p>` : '';
  const bullets = entry.bullets.length
    ? `<ul>${entry.bullets.map((b) => `<li data-item="${escapeHtml(b.id)}">${escapeHtml(b.text)}</li>`).join('')}</ul>`
    : '';
  return `<div class="entry" data-entry="${escapeHtml(entry.id)}">${head}${text}${bullets}</div>`;
}

function renderSection(section: Section): string {
  if (section.entries.length === 0) return '';
  return `<section data-section="${escapeHtml(section.id)}"><h2>${escapeHtml(section.title)}</h2>${section.entries
    .map(renderEntry)
    .join('')}</section>`;
}

export function renderResumeHtml(resume: Resume, options: RenderOptions): string {
  const { basics } = resume;
  const contact = [basics.email, basics.phone, ...basics.links]
    .filter((v): v is string => !!v)
    .map((v) => `<span>${escapeHtml(v)}</span>`)
    .join('');
  const base = escapeHtml(options.fontBase);
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<title>${escapeHtml(basics.name)} 이력서</title>
<link rel="stylesheet" href="${base}400.css">
<link rel="stylesheet" href="${base}700.css">
<style>${STYLE}</style>
</head>
<body>
<div class="page">
<header>
<h1>${escapeHtml(basics.name)}</h1>
${basics.headline ? `<div class="headline">${escapeHtml(basics.headline)}</div>` : ''}
${contact ? `<div class="contact">${contact}</div>` : ''}
</header>
${resume.sections.map(renderSection).join('\n')}
</div>
</body>
</html>`;
}
