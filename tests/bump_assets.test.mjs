// 자산 버전 스크립트(scripts/bump_assets.mjs). 저장소의 파일을 임시 폴더에 복사해서 고쳐 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { plan, write } from '../scripts/bump_assets.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = join(ROOT, 'scripts', 'bump_assets.mjs');

function copyRepo(t, { eol } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'bump-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of [...plan(ROOT).inputs, 'scripts/bump_assets.mjs']) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(root, file));
    if (eol && !file.endsWith('.png')) {
      const text = readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n');
      writeFileSync(join(root, file), text.replace(/\n/g, eol));
    }
  }
  return root;
}

const check = (root) => spawnSync(process.execPath, [join(root, 'scripts', 'bump_assets.mjs'), '--check'], { encoding: 'utf8' });
const versions = (root) => { const { lockVersion, appVersion, doseVersion } = plan(root); return { lockVersion, appVersion, doseVersion }; };

test('the committed files carry the versions their contents give', () => {
  // 실패하면: node scripts/bump_assets.mjs
  assert.deepEqual(plan(ROOT).stale, []);
  assert.match(execFileSync(process.execPath, [SCRIPT, '--check'], { encoding: 'utf8' }), /up to date/);
});

test('a changed shell file fails --check until the versions are written, and writing twice gives the same value', (t) => {
  const root = copyRepo(t);
  const before = versions(root);
  appendFileSync(join(root, 'garmin-weight/app.js'), '// changed\n');
  const failed = check(root);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /garmin-weight\/sw\.js.*node scripts\/bump_assets\.mjs/s);
  assert.equal(versions(root).lockVersion, before.lockVersion);

  const first = write(root);
  assert.notEqual(first.appVersion, before.appVersion);
  assert.match(first.appVersion, /^[0-9a-z]+$/);
  assert.equal(check(root).status, 0);
  const second = write(root);
  assert.deepEqual([second.appVersion, second.stale], [first.appVersion, []]);
});

const DOSE_FILES = new Set(['me/dose/style.css', 'me/dose/dose-entry.js',
  ...['tokens.css', 'app.helpers.js', 'dose-trend.js', 'private-log.js'].map((name) => `garmin-weight/${name}`)]);

test('the note page carries one version on every file it loads', () => {
  const page = readFileSync(join(ROOT, 'me/dose/index.html'), 'utf8');
  const loaded = [...page.matchAll(/<(?:script[^>]+src|link rel="stylesheet" href)="([^"]+)"/g)].map((match) => match[1]);
  const own = loaded.filter((path) => !path.includes('/vault/'));
  assert.equal(own.length, DOSE_FILES.size);
  for (const path of own) assert.equal(path.split('?v=')[1], plan(ROOT).doseVersion, path);
});

test('every file of the shell, the lock module and the note page moves a version', (t) => {
  const root = copyRepo(t);
  for (const file of plan(ROOT).inputs) {
    // 버전만 적히는 화면은 어느 버전에도 들어가지 않는다.
    if (file === 'dashboard.html' || file === 'vault/index.html' || file === 'me/dose/index.html') continue;
    write(root);
    const before = versions(root);
    const original = readFileSync(join(root, file));
    appendFileSync(join(root, file), '\n ');
    const after = versions(root);
    assert.equal(after.appVersion !== before.appVersion, !file.startsWith('me/dose/'), file);
    assert.equal(after.doseVersion !== before.doseVersion, DOSE_FILES.has(file), file);
    assert.equal(after.lockVersion !== before.lockVersion, file.startsWith('vault/'), file);
    writeFileSync(join(root, file), original);
  }
});

test('the lock version is the same in the three pages and reaches the weight app version', (t) => {
  const root = copyRepo(t);
  const before = versions(root);
  appendFileSync(join(root, 'vault/vault.js'), '// changed\n');
  const after = write(root);
  assert.notEqual(after.lockVersion, before.lockVersion);
  assert.notEqual(after.appVersion, before.appVersion);
  for (const page of ['vault/index.html', 'dashboard.html', 'garmin-weight/index.html', 'me/dose/index.html']) {
    const used = [...readFileSync(join(root, page), 'utf8').matchAll(/(?:vault-core\.js|vault\.js|page\.js|vault\.css)\?v=([0-9a-z]+)/g)];
    assert.ok(used.length >= 3, page);
    for (const match of used) assert.equal(match[1], after.lockVersion, page);
  }
});

test('CRLF and LF checkouts give the same versions, and writing keeps the line endings', (t) => {
  const lf = copyRepo(t, { eol: '\n' });
  const crlf = copyRepo(t, { eol: '\r\n' });
  assert.deepEqual(versions(crlf), versions(lf));
  appendFileSync(join(crlf, 'garmin-weight/style.css'), '\r\n');
  write(crlf);
  assert.doesNotMatch(readFileSync(join(crlf, 'garmin-weight/index.html'), 'utf8'), /(^|[^\r])\n/);
});

test('an unknown option writes nothing', (t) => {
  const root = copyRepo(t);
  appendFileSync(join(root, 'garmin-weight/app.js'), '// changed\n');
  const done = spawnSync(process.execPath, [join(root, 'scripts', 'bump_assets.mjs'), '--chek'], { encoding: 'utf8' });
  assert.equal(done.status, 2);
  assert.equal(check(root).status, 1);
});
