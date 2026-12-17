// Git에 실제로 저장되는 내용을 검사한다. 파일명, 본문, 커밋 메시지는 로그에 출력하지 않는다.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';

const git = (...args) =>
  execFileSync('git', ['--no-replace-objects', ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
const normalize = (s) => s.normalize('NFKC').toLowerCase();
const compact = (s) => normalize(s).replace(/[\s.-]+/gu, '');

function localMarkers() {
  const filename = process.env.DYM_PRIVACY_FILE;
  if (!filename) return [];
  // Windows에서 Git의 긴 경로와 임시 폴더의 8.3 별칭이 같은 디렉터리를 가리킬 수 있다.
  const root = realpathSync.native(git('rev-parse', '--show-toplevel').trim());
  const file = realpathSync.native(filename);
  const rel = relative(root, file);
  if (!isAbsolute(rel) && !rel.startsWith(`..${sep}`)) throw new Error();
  const markers = readFileSync(file, 'utf8').split(/\r?\n/).map(compact).filter(Boolean);
  if (!markers.length) throw new Error();
  return markers;
}

const excluded =
  /(?:^|\/)(?:\.deungyongmun|auth-(?:password|session-key)[^/]*|\.env(?:\.(?!example$)[^/]*)?)(?:\/|$)|^(?:backups|exports|uploads)\/|\.(?:db|sqlite3?|lbug)(?:[.-].*)?$|\.(?:wal|bak|log|key|pem|p12|pfx|pdf|zip|tar|tgz|tar\.gz|docx|hwpx?)$/i;
const key = /-----BEGIN (?:[\w]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_[\w]{32,}|github_pat_[\w]{35,}|sk-[\w-]{40,}|AKIA[A-Z0-9]{16})\b/;
const phone = /(?<!\d)(?:0|\+82[ .-]?)1[016789][ .-]?\d{3,4}[ .-]?\d{4}(?!\d)/g;
const email = /[\w.+-]{1,80}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/g;
const example =
  /@(?:example\.(?:com|net|org|test)|users\.noreply\.github\.com|deungyongmun\.local)$|^(?:(?:git|support)@github\.com|noreply@(?:github\.com|anthropic\.com))$/;

function sensitive(text, markers) {
  if (markers.length) {
    const value = compact(text);
    if (markers.some((marker) => value.includes(marker))) return '로컬 보호 문구';
  }
  if (/^\s*\{/.test(text) && /"basics"\s*:\s*\{/.test(text) && /"sections"\s*:\s*\[/.test(text)) return '이력서 내보내기';
  if (/<html[\s>]/i.test(text) && /(?:base64,[a-z0-9+/]{4096}|<meta[^>]+content=["']Notion["'])/i.test(text)) return '내보낸 HTML 문서';
  if (key.test(text)) return '인증 키';
  const normalized = normalize(text);
  if (normalized.match(phone)?.some((s) => s !== '010-0000-0000')) return '휴대전화 번호';
  if (normalized.match(email)?.some((s) => !example.test(s))) return '이메일 주소';
  return null;
}

function check() {
  const markers = localMarkers();
  const seen = new Set();
  const paths = new Set();
  const problems = new Set();
  function inspect(oid, type) {
    if (seen.has(oid)) return;
    seen.add(oid);
    const body = git('cat-file', type, oid);
    const reason = body.startsWith('PK\x03\x04') || /^(?:SQLite format 3|%PDF-)/.test(body) ? 'DB 또는 문서' : sensitive(body, markers);
    if (reason) problems.add(`${type} ${oid.slice(0, 10)} — ${reason}`);
  }
  function files(records) {
    for (const entry of records.split('\0')) {
      if (!entry) continue;
      const tab = entry.indexOf('\t');
      const path = entry.slice(tab + 1);
      const oid = entry
        .slice(0, tab)
        .split(' ')
        .find((value) => /^[0-9a-f]{40,64}$/.test(value));
      if (!oid) throw new Error();
      if (!paths.has(path)) {
        paths.add(path);
        const reason = excluded.test(normalize(path)) ? '개인 파일 경로' : sensitive(path, markers);
        if (reason) problems.add(`blob ${oid.slice(0, 10)} — ${reason}`);
      }
      inspect(oid, 'blob');
    }
  }
  if (process.argv[2] === '--pre-push') {
    // 중간 커밋에 넣었다가 지운 파일과 이름만 바꾼 파일도 검사한다.
    for (const line of readFileSync(0, 'utf8').trim().split('\n').filter(Boolean)) {
      const [, head, , base] = line.split(' ');
      if (![head, base].every((id) => /^[0-9a-f]{40,64}$/.test(id))) throw new Error();
      if (/^0+$/.test(head)) continue;
      git('rev-parse', '--verify', `${head}^{commit}`);
      if (git('cat-file', '-t', head).trim() === 'tag') inspect(head, 'tag');
      const range = /^0+$/.test(base) ? head : `${base}..${head}`;
      for (const commit of git('rev-list', range).trim().split('\n').filter(Boolean)) {
        inspect(commit, 'commit');
        files(git('ls-tree', '-rz', '--full-tree', commit));
      }
    }
  } else {
    files(git('ls-files', '--stage', '--full-name', '-z'));
  }
  if (problems.size) {
    console.error('공개 전 확인이 필요합니다. Git 객체 ID로 로컬에서 확인하세요.');
    for (const message of problems) console.error(message);
    process.exitCode = 1;
  } else {
    console.log(`개인정보 검사 통과 (경로 ${paths.size}개, Git 객체 ${seen.size}개)`);
  }
}

try {
  check();
} catch {
  console.error('개인정보 검사를 완료하지 못했습니다. Git 저장소와 저장소 밖의 DYM_PRIVACY_FILE 설정을 확인하세요.');
  process.exitCode = 1;
}
