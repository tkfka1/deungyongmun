import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CompletionRequest } from '../ai/types.js';
import { importJob, JobImportError } from './import.js';
import { extractPageText, fetchJobText, parseJobUrl } from './publicPage.js';

test('job page extraction prefers JobPosting structured data and skips scripts in visible text', () => {
  const result = extractPageText(`<title>Backend</title><script type="application/ld+json">
    {"@graph":[{"@type":"Organization","name":"Site"},{"@type":"JobPosting","title":"백엔드","description":"Kotlin 개발"}]}
    </script><main><p>other</p></main>`);
  assert.match(result, /Kotlin 개발/);
  assert.doesNotMatch(result, /other|Organization/);
  assert.equal(extractPageText('<main><nav>메뉴</nav><p>테스트 &amp; 개발</p><script>ignored</script></main>'), '테스트 & 개발');
});

test('link import rejects non-public sources and nonstandard ports', async () => {
  assert.throws(() => parseJobUrl('file:///tmp/test'));
  assert.throws(() => parseJobUrl('https://user:pass@example.com'));
  assert.throws(() => parseJobUrl('http://example.com:8080'));
  await assert.rejects(fetchJobText(parseJobUrl('http://127.0.0.1/'), new AbortController().signal), /캡처나 공고 본문/);
});

test('job draft uses Kiro, sends the supplied image and leaves unknown fields blank', async () => {
  let sent: CompletionRequest | undefined;
  const ai = {
    complete: async (req: CompletionRequest) => {
      sent = req;
      return { text: '{"company":"예시 회사","title":"개발자","description":"Kotlin 경험"}', providerId: 'kiro', model: null };
    },
  };
  const image = { mimeType: 'image/png', data: 'iVBORw0KGgo=' };
  const signal = new AbortController().signal;
  const result = await importJob(ai, { image, text: 'Kotlin 개발자', url: 'http://127.0.0.1/' }, signal);
  assert.equal(sent?.providerId, 'kiro');
  assert.deepEqual(sent?.image, image);
  assert.match(sent?.prompt ?? '', /Kotlin 개발자/);
  assert.equal(result.location, '');
  assert.match(result.warning, /캡처나 공고 본문/);
  await assert.rejects(importJob(ai, { image: { mimeType: 'image/png', data: 'abcd' } }, signal), (err) => err instanceof JobImportError && err.status === 400);
});

test('job import explains Kiro monthly quota without copying provider diagnostics', async () => {
  const ai = {
    complete: async () => {
      throw new Error("You've reached your monthly usage limit. Please return next month to continue building. Request ID: provider-internal");
    },
  };
  await assert.rejects(importJob(ai, { text: 'Kotlin 개발자' }, new AbortController().signal), {
    status: 429,
    message: 'Kiro 월간 사용량 한도에 도달했습니다. 지금은 직접 입력으로 공고를 등록할 수 있습니다.',
  });
});
