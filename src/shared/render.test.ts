import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { renderResumeHtml } from './render.js';
import { collectItems, TEMPLATES, validateResume } from './resume.js';
import { sampleResume } from './sample.js';

describe('render templates', () => {
  const ids = [...collectItems(sampleResume).keys()];

  for (const t of TEMPLATES) {
    test(`${t.id}: every sentence keeps its data-item mark`, () => {
      const html = renderResumeHtml({ ...sampleResume, template: t.id }, { fontBase: '/fonts/' });
      assert.match(html, new RegExp(`data-template="${t.id}"`));
      for (const id of ids) assert.ok(html.includes(`data-item="${id}"`), `${t.id} missing ${id}`);
    });
  }

  test('no template means classic; option overrides the saved one', () => {
    assert.match(renderResumeHtml(sampleResume, { fontBase: '/f/' }), /data-template="classic"/);
    assert.match(renderResumeHtml({ ...sampleResume, template: 'modern' }, { fontBase: '/f/', template: 'compact' }), /data-template="compact"/);
  });

  test('sidebar puts skills and education in the side column', () => {
    const html = renderResumeHtml({ ...sampleResume, template: 'sidebar' }, { fontBase: '/f/' });
    const side = html.slice(html.indexOf('<aside class="side">'), html.indexOf('</aside>'));
    const skills = sampleResume.sections.find((s) => s.kind === 'skills')!;
    const exp = sampleResume.sections.find((s) => s.kind === 'experience')!;
    assert.ok(side.includes(`data-section="${skills.id}"`));
    assert.ok(!side.includes(`data-section="${exp.id}"`));
  });

  test('validate accepts known templates and rejects unknown ones', () => {
    assert.equal(validateResume({ ...sampleResume, template: 'minimal' }), null);
    assert.match(validateResume({ ...sampleResume, template: 'nope' }) ?? '', /레이아웃/);
  });
});
