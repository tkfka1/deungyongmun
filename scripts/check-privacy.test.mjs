import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./check-privacy.mjs', import.meta.url));

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'privacy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  mkdirSync(cwd);
  const env = { ...process.env, DYM_PRIVACY_FILE: join(root, 'markers') };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const write = (name, text) => writeFileSync(join(cwd, name), text);
  const stage = (name, text) => {
    write(name, text);
    git('add', '-f', name);
  };
  const check = (input) => spawnSync(process.execPath, [script, ...(input ? ['--pre-push'] : [])], { cwd, env, encoding: 'utf8', input });
  git('init', '-q');
  git('config', 'user.name', 'Example');
  git('config', 'user.email', 'demo@example.com');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(env.DYM_PRIVACY_FILE, '테스트전용문구');
  return { git, write, stage, check, env, root, cwd };
}

test('checks staged content, disguised exports and file names without logging private text', (t) => {
  const { stage, write, check } = setup(t);
  stage('.env.example', 'demo@example.com 010-0000-0000');
  assert.equal(check().status, 0);
  stage('테스트전용문구.db-wal', 'cache');
  stage('test.txt', '테스트 전용 문구');
  write('test.txt', 'safe');
  stage('one.txt', 'SQLite format 3\0');
  stage('two.txt', JSON.stringify({ basics: {}, sections: [] }));
  stage('three.txt', 'demo@' + 'private.invalid');
  stage('four.txt', ['010', '0000', '0001'].join('-'));
  stage('five.txt', '-----BEGIN ' + 'PRIVATE KEY-----');
  stage('six.txt', `<html><style>url(data:application/octet-stream;base64,${'a'.repeat(4200)})</style></html>`);
  const result = check();
  assert.equal(result.status, 1);
  for (const reason of ['개인 파일 경로', '로컬 보호 문구', 'DB 또는 문서', '이력서 내보내기', '이메일 주소', '휴대전화 번호', '인증 키', '내보낸 HTML 문서']) {
    assert.ok(result.stderr.includes(reason), reason);
  }
  assert.doesNotMatch(result.stdout + result.stderr, /테스트|private\.invalid|0000-0001|\.db-wal|PRIVATE KEY/);
});

test('pre-push inspects intermediate commits, commit messages and renames even if the head is clean', (t) => {
  const { git, stage, check } = setup(t);
  stage('base', 'demo');
  git('commit', '-qm', 'start');
  const base = git('rev-parse', 'HEAD');
  const push = () => check(`refs/heads/main ${git('rev-parse', 'HEAD')} refs/heads/main ${base}\n`);
  stage('next', 'safe');
  git('commit', '-qm', 'next\n\nSigned-off-by: dependabot[bot] <support@github.com>');
  assert.equal(push().status, 0);
  git('mv', 'base', 'auth-session-key');
  git('commit', '-qm', '테스트 전용 문구');
  git('mv', 'auth-session-key', 'base');
  git('commit', '-qm', 'restore');
  assert.equal(check().status, 0);
  const result = push();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /개인 파일 경로/);
  assert.match(result.stderr, /commit [a-f0-9]+ — 로컬 보호 문구/);
  assert.doesNotMatch(result.stderr, /테스트|auth-session-key/);
});

test('a missing marker file or a file in the repository fails closed', (t) => {
  const { write, check, env, root, cwd } = setup(t);
  rmSync(env.DYM_PRIVACY_FILE);
  assert.equal(check().status, 1);
  write('private', 'sample');
  env.DYM_PRIVACY_FILE = join(cwd, 'private');
  assert.equal(check().status, 1);
  const alias = join(root, 'alias');
  symlinkSync(cwd, alias, process.platform === 'win32' ? 'junction' : 'dir');
  env.DYM_PRIVACY_FILE = join(alias, 'private');
  assert.equal(check().status, 1);
});
