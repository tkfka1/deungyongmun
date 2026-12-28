// 이력서 → HTML 문서.
// 화면 미리보기와 PDF가 같은 함수를 쓴다. 그래서 화면에서 본 모양이 그대로 PDF가 된다.
// 레이아웃(resume.template)마다 CSS만 바뀌고, 문장의 data-item 표시는 모두 같다 (체크·제안이 이 표시를 쓴다).
import type { Entry, Resume, Section, SectionKind, TemplateId } from './resume.js';

export interface RenderOptions {
  /** 폰트 CSS가 있는 경로. 미리보기는 '/fonts/', PDF는 내부 주소를 쓴다. */
  fontBase: string;
  /** 지정하면 resume.template 대신 이 레이아웃으로 그린다 (레이아웃 고르기 미리보기). */
  template?: TemplateId;
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ESCAPES[ch]!);
}

const BASE = `
@page { size: A4; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: 'Noto Sans KR', sans-serif; color: #111827; background: #fff;
  font-size: 10pt; line-height: 1.6; overflow-wrap: anywhere; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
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
p { margin: 2pt 0 0; white-space: pre-line; }
.connection { display:grid; grid-template-columns: minmax(0,1fr) fit-content(32%) minmax(0,1fr); align-items:center; gap:6pt; margin:4pt 0; font-size:9pt; text-align:center; break-inside:avoid; }
.connection span { border:1px solid currentColor; border-radius:3pt; padding:2pt 6pt; }
.connection small { font-size:8pt; }
`;

const THEMES: Record<TemplateId, string> = {
  classic: '',
  modern: `
header { padding-left: 10pt; border-left: 4pt solid #c0392b; }
h1 { font-size: 22pt; }
.headline { color: #c0392b; font-weight: 700; }
h2 { border-bottom: 0; color: #c0392b; font-size: 10.5pt; letter-spacing: 0.08em; padding-bottom: 0; }
h2::after { content: ''; display: block; height: 1pt; margin-top: 3pt; background: #f1c4be; }
.entry-title { color: #111827; }
.period { color: #9b4a40; }
li::marker { color: #c0392b; }
`,
  sidebar: `
.page { padding: 0; display: grid; grid-template-columns: 62mm 1fr; min-height: 297mm; }
.side { background: #1f2937; color: #e5e7eb; padding: 16mm 7mm 16mm 9mm; }
.main { padding: 16mm 14mm 16mm 10mm; }
.side h1 { color: #fff; font-size: 18pt; line-height: 1.25; }
.side .headline { color: #f3d48b; }
.side .contact { color: #cbd5e1; display: flex; flex-direction: column; gap: 2pt; overflow-wrap: anywhere; }
.side .contact span + span::before { content: none; }
.side h2 { color: #f3d48b; border-bottom-color: #4b5563; font-size: 10pt; }
.side .entry-head { display: block; }
.side .entry-sub, .side .period { color: #cbd5e1; }
.side .period { display: block; white-space: normal; }
.side .entry-sub::before { content: none; }
.side .entry-sub { display: block; }
.side ul { padding-left: 10pt; }
`,
  minimal: `
.page { padding: 22mm 24mm; }
h1 { font-size: 24pt; font-weight: 400; letter-spacing: -0.01em; }
.headline { color: #6b7280; }
section { margin-top: 18pt; display: grid; grid-template-columns: 30mm 1fr; column-gap: 8mm; }
h2 { border-bottom: 0; padding: 0; font-size: 9pt; font-weight: 700; color: #6b7280; letter-spacing: 0.12em; }
section > .entry:first-of-type { margin-top: 0; }
section > .entry { grid-column: 2; }
section > h2 { grid-column: 1; grid-row: 1 / span 20; }
ul { padding-left: 10pt; }
`,
  report: `
body { font-size: 10.5pt; line-height: 1.65; }
header { border-bottom: 2pt solid currentColor; padding-bottom: 9pt; }
h2 { font-size: 12pt; margin-bottom: 5pt; border: 0; break-after: avoid; }
.entry { margin-top: 8pt; word-break: keep-all; }
.entry + .entry { border-top: .5pt solid currentColor; padding-top: 8pt; }
/* 짧은 목록은 간격을 줄이고, 경력기술서 끝의 기술 설명에는 본문 간격을 유지한다. */
section:is([data-kind="skills"]:not(:last-child), [data-kind="education"], [data-kind="certifications"]) .entry + .entry {
  margin-top: 4pt; padding-top: 4pt;
}
.entry-title { font-size: 11pt; }
.period { font-variant-numeric: tabular-nums; }
li { margin: 2pt 0; }
@media print {
  @page { margin: 15mm 17mm 17mm; @bottom-right { content: counter(page) " / " counter(pages); font: 9pt 'Noto Sans KR', sans-serif; } }
  section[data-kind="skills"]:last-child { break-inside: avoid; }
  .page { width: auto; min-height: 0; padding: 0; }
}
`,
  compact: `
body { font-size: 9pt; line-height: 1.45; }
.page { padding: 11mm 12mm; }
h1 { font-size: 16pt; }
.headline { font-size: 9.5pt; }
.contact { font-size: 8pt; }
section { margin-top: 8pt; }
h2 { font-size: 9.5pt; margin-bottom: 3pt; border-bottom-width: 1pt; }
.entry { margin-top: 3pt; }
.period { font-size: 8pt; }
li { margin: 0; }
`,
};

/** 사이드바 레이아웃에서 왼쪽 칸으로 가는 섹션 */
const SIDE_KINDS: SectionKind[] = ['skills', 'education', 'certifications'];

function renderEntry(entry: Entry): string {
  const head =
    entry.title || entry.period
      ? `<div class="entry-head"><div><span class="entry-title">${escapeHtml(entry.title)}</span>${
          entry.subtitle ? `<span class="entry-sub">${escapeHtml(entry.subtitle)}</span>` : ''
        }</div>${entry.period ? `<div class="period">${escapeHtml(entry.period)}</div>` : ''}</div>`
      : '';
  const text = entry.text ? `<p data-item="${escapeHtml(entry.text.id)}">${escapeHtml(entry.text.text)}</p>` : '';
  const bullets = entry.bullets.length ? `<ul>${entry.bullets.map((b) => `<li data-item="${escapeHtml(b.id)}">${escapeHtml(b.text)}</li>`).join('')}</ul>` : '';
  const connections = (entry.connections ?? [])
    .filter((c) => c.from.trim() && c.label.trim() && c.to.trim())
    .map((c) => `<div class="connection"><span>${escapeHtml(c.from)}</span><small>${escapeHtml(c.label)} →</small><span>${escapeHtml(c.to)}</span></div>`)
    .join('');
  return `<div class="entry" data-entry="${escapeHtml(entry.id)}">${head}${text}${bullets}${connections}</div>`;
}

function renderSection(section: Section): string {
  if (section.entries.length === 0) return '';
  return `<section data-section="${escapeHtml(section.id)}" data-kind="${escapeHtml(String(section.kind))}"><h2>${escapeHtml(section.title)}</h2>${section.entries.map(renderEntry).join('')}</section>`;
}

export function renderResumeHtml(resume: Resume, options: RenderOptions): string {
  const template: TemplateId = options.template ?? resume.template ?? 'classic';
  const { basics } = resume;
  const contact = [basics.email, basics.phone, ...basics.links]
    .filter((v): v is string => !!v)
    .map((v) => `<span>${escapeHtml(v)}</span>`)
    .join('');
  const header = `<header>
<h1>${escapeHtml(basics.name)}</h1>
${basics.headline ? `<div class="headline">${escapeHtml(basics.headline)}</div>` : ''}
${contact ? `<div class="contact">${contact}</div>` : ''}
</header>`;
  let body: string;
  if (template === 'sidebar') {
    const side = resume.sections.filter((s) => SIDE_KINDS.includes(s.kind));
    const main = resume.sections.filter((s) => !SIDE_KINDS.includes(s.kind));
    body = `<aside class="side">${header}${side.map(renderSection).join('\n')}</aside><div class="main">${main.map(renderSection).join('\n')}</div>`;
  } else {
    body = `${header}\n${resume.sections.map(renderSection).join('\n')}`;
  }
  const base = escapeHtml(options.fontBase);
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<title>${escapeHtml(basics.name)} 이력서</title>
<link rel="stylesheet" href="${base}400.css">
<link rel="stylesheet" href="${base}700.css">
<style>${BASE}${THEMES[template]}</style>
</head>
<body data-template="${template}">
<div class="page">
${body}
</div>
</body>
</html>`;
}
