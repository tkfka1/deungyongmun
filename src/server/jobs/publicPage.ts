import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList } from 'node:net';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';

const blocked = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  blocked.addSubnet(address, bits, 'ipv4');

const fallback = '공고 페이지를 읽을 수 없습니다. 캡처나 공고 본문을 붙여 넣어 주세요.';
const MAX_BYTES = 2 * 1024 * 1024;

function pageRequest(url: URL, address: string, signal: AbortSignal): Promise<{ redirect?: string; text?: string }> {
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const request = send(
      url,
      {
        family: 4,
        lookup: (_host, _opts, done) => done(null, address, 4),
        agent: false,
        signal,
        headers: { Accept: 'text/html, text/plain', 'User-Agent': 'deungyongmun/0.1' },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.destroy();
          resolve({ redirect: res.headers.location });
          return;
        }
        const type = (res.headers['content-type'] ?? '').toLowerCase();
        if (status !== 200 || !/^text\/(html|plain)(?:;|$)/.test(type)) {
          res.destroy();
          reject(new Error(fallback));
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > MAX_BYTES) {
            res.destroy(new Error(fallback));
            return;
          }
          chunks.push(chunk);
        });
        res.once('error', reject);
        res.once('end', () => {
          try {
            const encoding = /charset\s*=\s*["']?(euc-kr|ks_c_5601-1987|cp949)/.test(type) ? 'euc-kr' : 'utf-8';
            const body = new TextDecoder(encoding).decode(Buffer.concat(chunks));
            resolve({ text: type.startsWith('text/html') ? extractPageText(body) : body.trim().slice(0, 40_000) });
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    request.once('error', reject).end();
  });
}

export function parseJobUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('공고 링크는 http:// 또는 https://로 시작해야 합니다.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) {
    throw new Error('공개 웹페이지의 일반 주소를 입력해 주세요.');
  }
  url.hash = '';
  return url;
}

export async function fetchJobText(url: URL, signal: AbortSignal): Promise<string> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  try {
    for (let redirects = 0; redirects <= 4; redirects++) {
      requestSignal.throwIfAborted();
      const { address } = await lookup(url.hostname, { family: 4 });
      if (blocked.check(address, 'ipv4')) throw new Error(fallback);
      const result = await pageRequest(url, address, requestSignal);
      if (result.redirect) {
        url = parseJobUrl(new URL(result.redirect, url).href);
        continue;
      }
      if (!result.text || result.text.length < 30) throw new Error(fallback);
      return result.text;
    }
  } catch {
    throw new Error(fallback);
  }
  throw new Error(fallback);
}

type Node = DefaultTreeAdapterTypes.Node;
const ignored = new Set(['script', 'style', 'noscript', 'svg', 'template', 'nav', 'footer', 'aside']);
const block = new Set(['p', 'li', 'h1', 'h2', 'h3', 'h4', 'div', 'section', 'br', 'tr']);
const children = (n: Node): Node[] => ('childNodes' in n ? n.childNodes : []);

function plain(node: Node): string {
  if ('value' in node) return node.value;
  if ('tagName' in node && ignored.has(node.tagName)) return '';
  const text = children(node).map(plain).join('');
  return 'tagName' in node && block.has(node.tagName) ? `\n${text}\n` : text;
}

function postings(value: unknown): object[] {
  if (Array.isArray(value)) return value.flatMap(postings);
  if (!value || typeof value !== 'object') return [];
  const item = value as Record<string, unknown>;
  return item['@type'] === 'JobPosting' || (Array.isArray(item['@type']) && item['@type'].includes('JobPosting')) ? [item] : postings(item['@graph']);
}

export function extractPageText(html: string): string {
  let title = '';
  let body: Node | undefined;
  let main: Node | undefined;
  const found: object[] = [];
  function walk(node: Node) {
    if ('tagName' in node) {
      if (node.tagName === 'title') title = plain(node);
      if (node.tagName === 'body') body = node;
      if (node.tagName === 'main' && !main) main = node;
      if (node.tagName === 'script' && node.attrs.some((a) => a.name === 'type' && a.value === 'application/ld+json')) {
        try {
          found.push(...postings(JSON.parse(children(node).map(plain).join(''))));
        } catch {
          // 구조화 데이터가 깨진 경우 화면 본문을 읽는다.
        }
      }
    }
    children(node).forEach(walk);
  }
  const doc = parse(html);
  walk(doc);
  return `${title}\n${found.length ? JSON.stringify(found) : plain(main ?? body ?? doc)}`
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n\s*\n/g, '\n\n')
    .trim()
    .slice(0, 40_000);
}
