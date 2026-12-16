// 봉인 도구(scripts/vault_seal.mjs)를 임시 폴더에서 실제로 돌려 본다. 실제 금고(vault/)와 실제 키 파일은 건드리지 않는다.
// 여기 나오는 코드와 키는 모두 테스트용이다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const Core = createRequire(import.meta.url)('../vault/vault-core.js');
const TOOL = fileURLToPath(new URL('../scripts/vault_seal.mjs', import.meta.url));
const SRC = fileURLToPath(new URL('./fixtures/vault/src/', import.meta.url));
const PAGE_ONE = path.join(SRC, 'one', 'index.html');
const CODE = 'seal-test-code-not-real-1';
const OTHER_CODE = 'seal-test-code-not-real-2';
const FAST = ['--iterations', String(Core.MIN_ITERATIONS)];
const HAS_GIT = spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0;

// 임시 폴더 하나에 사이트 저장소(repo/)와 그 밖의 키 파일 자리(private/keys.json)를 둔다.
function sandbox(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vault-seal-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  const keys = path.join(dir, 'private', 'keys.json');
  const outputs = [];
  const run = (args, { code, env = {}, keysFlag = true } = {}) => {
    const fullEnv = { ...process.env };
    for (const name of ['VAULT_CODE', 'VAULT_KEYS_FILE', 'VAULT_DEBUG']) delete fullEnv[name];
    Object.assign(fullEnv, env);
    if (code !== undefined) fullEnv.VAULT_CODE = code;
    const result = spawnSync(process.execPath, [TOOL, '--repo', repo, ...(keysFlag ? ['--keys', keys] : []), ...args], { env: fullEnv, encoding: 'utf8' });
    outputs.push(result.stdout, result.stderr);
    return { status: result.status, out: result.stdout, err: result.stderr };
  };
  return { dir, repo, keys, run, outputs };
}

function ok(result) {
  assert.equal(result.status, 0, `${result.out}${result.err}`);
  return result;
}

function fails(result, pattern, status = 1) {
  assert.equal(result.status, status, `${result.out}${result.err}`);
  if (pattern) assert.match(result.err, pattern);
  return result;
}

function files(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.name === '.git') return [];
    return entry.isDirectory() ? files(full, base) : [path.relative(base, full).split(path.sep).join('/')];
  }).sort();
}

const snapshot = (dir) => Object.fromEntries(files(dir).map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')]));
const readJson = (...parts) => JSON.parse(fs.readFileSync(path.join(...parts), 'utf8'));
const privateKeys = (box) => readJson(box.keys).scopes;
const scopeKey = (box, scope) => Core.importScopeKey(Core.fromBase64(privateKeys(box)[scope].key));
const sealedId = (result) => /vault\/\?p=([a-z0-9]+)/.exec(result.out)[1];

function start(t, scopes = 'me,family') {
  const box = sandbox(t);
  ok(box.run(['init', '--scopes', scopes]));
  ok(box.run(['slot', 'add', '--slot', 'main', '--scopes', scopes, ...FAST], { code: CODE }));
  return box;
}

test('처음부터 끝까지: 만들고, 봉인하고, 확인하고, 다시 봉인하고, 지운다', async (t) => {
  const box = start(t);
  const sealArgs = (scope, title, id) => ['seal', '--scope', scope, '--title', title, '--summary', '요약 한 줄',
    '--site-path', '/one/index.html', ...(id ? ['--id', id] : []), PAGE_ONE];
  const sealed = ok(box.run(sealArgs('me', '비밀 계획')));
  const id = sealedId(sealed);
  assert.match(id, /^[0-9a-f]{24}$/);
  assert.match(sealed.out, /git add vault && git commit -m "vault: update"/);
  assert.deepEqual(files(box.repo), [`vault/b/${id}.enc.json`, 'vault/index.enc.json', 'vault/keys.json']);

  // 브라우저가 하는 대로 푼다: 코드 → 열쇠 칸 → 범위 키 → 묶음.
  const opened = await Core.openKeys(CODE, readJson(box.repo, 'vault', 'keys.json'));
  assert.deepEqual(Object.keys(opened.keys).sort(), ['family', 'me']);
  const html = await Core.decryptPage(opened.keys.me.key, readJson(box.repo, 'vault', 'b', `${id}.enc.json`), id);
  assert.ok(html.includes('fixture-marker-me-0001'));
  // 페이지가 부르던 파일은 모두 묶음 안에 들어간다.
  assert.doesNotMatch(html, /<link[^>]*stylesheet/i);
  assert.doesNotMatch(html, /<script[^>]*\ssrc=/i);
  assert.match(html, /<style>[\s\S]*#heading \{ color: rgb\(1, 2, 3\); \}[\s\S]*url\("data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+"\)/);
  assert.match(html, /<img id="dot" src="data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+" alt=""/);
  assert.ok(html.includes("'<\\/script>'"), 'a closing script tag inside a script is escaped');
  // defer였던 스크립트는 본문 끝으로 간다(문서를 다 읽은 뒤에 돌던 것이므로).
  assert.ok(html.indexOf('late-script-ran') > html.indexOf("dataset.external"));
  assert.ok(html.indexOf('late-script-ran') < html.indexOf('</body>'));
  // 남은 상대 주소는 사이트 루트 기준으로 바뀐다.
  assert.ok(html.includes('<a id="home" href="/index.html">'));
  assert.ok(html.includes('<a id="abs" href="/elsewhere.html">'));

  assert.equal(ok(box.run(['list'])).out.trim(), `me\t${id}\t비밀 계획`);
  const verified = ok(box.run(['verify'], { code: CODE }));
  assert.match(verified.out, /열쇠 칸 1개 · 목록 1개 · 묶음 1개 · 문제 0개/);
  assert.match(verified.out, /코드가 여는 칸: main \(범위: family, me\)/);

  // 바뀐 것이 없으면 파일을 다시 쓰지 않는다. 제목만 바뀌면 목록만 바뀐다.
  const first = snapshot(box.repo);
  assert.match(ok(box.run(sealArgs('me', '비밀 계획', id))).out, /바뀐 것이 없습니다/);
  assert.deepEqual(snapshot(box.repo), first);
  ok(box.run(sealArgs('me', '새 제목', id)));
  const renamed = snapshot(box.repo);
  assert.equal(renamed[`vault/b/${id}.enc.json`], first[`vault/b/${id}.enc.json`]);
  assert.notEqual(renamed['vault/index.enc.json'], first['vault/index.enc.json']);
  assert.equal(ok(box.run(['list'])).out.trim(), `me\t${id}\t새 제목`);

  // 같은 id를 다른 범위로 봉인하면 그 범위로 옮겨 간다.
  ok(box.run(sealArgs('family', '새 제목', id)));
  assert.equal(ok(box.run(['list'])).out.trim(), `family\t${id}\t새 제목`);
  assert.deepEqual(Object.keys(readJson(box.repo, 'vault', 'index.enc.json').lists), ['family']);
  assert.equal(readJson(box.repo, 'vault', 'b', `${id}.enc.json`).scope, 'family');
  await assert.rejects(Core.decryptPage(opened.keys.me.key, readJson(box.repo, 'vault', 'b', `${id}.enc.json`), id));
  assert.match(ok(box.run(['verify'])).out, /묶음 1개 · 문제 0개/);

  ok(box.run(['remove', '--id', id]));
  assert.deepEqual(files(box.repo), ['vault/index.enc.json', 'vault/keys.json']);
  assert.deepEqual(readJson(box.repo, 'vault', 'index.enc.json'), { v: 1, lists: {} });
  assert.match(ok(box.run(['list'])).out, /잠긴 페이지가 없습니다/);
  assert.match(ok(box.run(['verify'])).out, /목록 0개 · 묶음 0개 · 문제 0개/);
  fails(box.run(['remove', '--id', id]), /그 id의 묶음이 없습니다/);
});

test('공개 파일과 화면에 코드, 키, 제목, 평문이 나오지 않는다', (t) => {
  const box = start(t);
  ok(box.run(['seal', '--scope', 'me', '--title', '아주드문제목', '--summary', '아주드문요약', '--site-path', '/one/index.html', PAGE_ONE]));
  ok(box.run(['data', '--scope', 'family', '--out', 'data/sample.enc.json', path.join(SRC, 'sample.json')]));
  ok(box.run(['verify', 'data/sample.enc.json'], { code: CODE }));
  ok(box.run(['slot', 'list']));

  const secrets = [CODE, ...Object.values(privateKeys(box)).map((entry) => entry.key)];
  const published = Object.values(snapshot(box.repo)).join('\n');
  for (const text of [...secrets, '아주드문제목', '아주드문요약', 'fixture-marker-me-0001', '테스트 데이터']) {
    assert.ok(!published.includes(text), 'published files leak a secret or plaintext');
  }
  // 화면에는 키와 코드가 나오지 않는다(제목은 list와 seal을 돌린 터미널에만 나온다).
  for (const text of secrets) assert.ok(!box.outputs.join('\n').includes(text), 'output leaks a secret');

  // 공개 파일에는 정해진 칸만 있다. 시각이나 이름 같은 것을 덧붙이지 않는다.
  const keysFile = readJson(box.repo, 'vault', 'keys.json');
  assert.deepEqual(Object.keys(keysFile), ['v', 'rev', 'slots']);
  assert.equal(keysFile.rev, 1);
  assert.deepEqual(Object.keys(keysFile.slots[0]), ['id', 'kdf', 'iterations', 'salt', 'keys']);
  assert.deepEqual(Object.keys(keysFile.slots[0].keys.me), ['kid', 'iv', 'data']);
  const index = readJson(box.repo, 'vault', 'index.enc.json');
  assert.deepEqual(Object.keys(index), ['v', 'lists']);
  const envelopes = [index.lists.me, readJson(box.repo, 'data', 'sample.enc.json'),
    ...files(path.join(box.repo, 'vault', 'b')).map((name) => readJson(box.repo, 'vault', 'b', name))];
  for (const envelope of envelopes) assert.deepEqual(Object.keys(envelope), ['v', 'alg', 'scope', 'kid', 'iv', 'data']);
  // 크기는 정해진 단위로만 변한다: 묶음 8 KiB, 목록과 데이터 512바이트(+ 인증 태그 16바이트).
  const size = (envelope) => Core.fromBase64(envelope.data).length - 16;
  assert.equal(size(envelopes[2]) % Core.PAD_PAGE, 0);
  assert.equal(size(envelopes[0]) % Core.PAD_DATA, 0);
  assert.equal(size(envelopes[1]), Core.PAD_DATA);
  if (process.platform !== 'win32') assert.equal(fs.statSync(box.keys).mode & 0o777, 0o600);
});

test('범위 키 파일은 저장소 밖에만 둘 수 있다', (t) => {
  const box = sandbox(t);
  const inside = path.join(box.repo, 'secret', 'keys.json');
  fails(box.run(['init', '--keys', inside], { keysFlag: false }), /저장소 밖에 둬야 합니다/);
  fails(box.run(['init'], { keysFlag: false, env: { VAULT_KEYS_FILE: inside } }), /저장소 밖에 둬야 합니다/);
  fails(box.run(['init', '--keys', path.join(box.repo, 'a', '..', 'keys.json')], { keysFlag: false }), /저장소 밖에 둬야 합니다/);
  if (process.platform === 'win32') {
    fails(box.run(['init', '--keys', path.join(box.repo.toUpperCase(), 'keys.json')], { keysFlag: false }), /저장소 밖에 둬야 합니다/);
  }
  fails(box.run(['init'], { keysFlag: false }), /범위 키 파일을 정해 주세요/);
  assert.deepEqual(files(box.repo), []);

  // 환경 변수로 정한 저장소 밖의 파일은 받는다.
  ok(box.run(['init'], { keysFlag: false, env: { VAULT_KEYS_FILE: box.keys } }));
  assert.deepEqual(Object.keys(privateKeys(box)).sort(), ['family', 'me', 'trip']);
  assert.deepEqual(files(box.repo), []);
});

test('init은 이미 있는 범위 키를 다시 만들지 않는다', (t) => {
  const box = sandbox(t);
  // 기본 범위: 나만(me), 가족(family), 여행 멤버(trip).
  assert.match(ok(box.run(['init'])).out, /범위 키를 만들었습니다: me, family, trip\n/);
  const first = fs.readFileSync(box.keys, 'utf8');
  assert.match(ok(box.run(['init'])).out, /이미 있는 범위입니다/);
  assert.equal(fs.readFileSync(box.keys, 'utf8'), first);

  ok(box.run(['init', '--scopes', 'work,me']));
  const scopes = privateKeys(box);
  assert.deepEqual(Object.keys(scopes), ['family', 'me', 'trip', 'work']);
  assert.equal(scopes.me.key, JSON.parse(first).scopes.me.key);
  assert.equal(scopes.family.key, JSON.parse(first).scopes.family.key);
  assert.notEqual(scopes.work.key, scopes.me.key);
  fails(box.run(['init', '--scopes', 'Not_Valid']), /범위 이름은/);
});

test('열쇠 칸: 코드마다 여는 범위가 다르고, 바꾸고 지울 수 있다', async (t) => {
  const box = start(t);
  ok(box.run(['slot', 'add', '--slot', 'guest', '--scopes', 'family', ...FAST], { code: OTHER_CODE }));
  assert.equal(ok(box.run(['slot', 'list'])).out, `main\tfamily,me\t${Core.MIN_ITERATIONS}회\nguest\tfamily\t${Core.MIN_ITERATIONS}회\n`);

  const keysPath = [box.repo, 'vault', 'keys.json'];
  assert.deepEqual(Object.keys((await Core.openKeys(CODE, readJson(...keysPath))).keys).sort(), ['family', 'me']);
  const guest = await Core.openKeys(OTHER_CODE, readJson(...keysPath), { extractable: true });
  assert.equal(guest.slot, 'guest');
  assert.deepEqual(Object.keys(guest.keys), ['family']);
  assert.equal(Core.toBase64(new Uint8Array(await crypto.subtle.exportKey('raw', guest.keys.family.key))), privateKeys(box).family.key);

  // 같은 이름으로 다시 만들면 코드가 바뀐다. 예전 코드로는 지금의 칸이 열리지 않는다.
  const replaced = ok(box.run(['slot', 'add', '--slot', 'guest', '--scopes', 'family', ...FAST], { code: 'seal-test-code-not-real-3' }));
  assert.match(replaced.out, /바꿨습니다/);
  await assert.rejects(Core.openKeys(OTHER_CODE, readJson(...keysPath)), (error) => error.code === 'code');
  assert.equal((await Core.openKeys('seal-test-code-not-real-3', readJson(...keysPath))).slot, 'guest');

  assert.equal(readJson(...keysPath).rev, 1);
  const removed = ok(box.run(['slot', 'remove', '--slot', 'guest']));
  assert.match(removed.out, /열쇠 판번호 2/);
  assert.equal(readJson(...keysPath).rev, 2);
  assert.deepEqual(readJson(...keysPath).slots.map((slot) => slot.id), ['main']);
  // slot revoke는 칸을 지우지 않고 판번호만 올린다.
  const revoked = ok(box.run(['slot', 'revoke']));
  assert.match(revoked.out, /열쇠 판번호를 3/);
  assert.equal(readJson(...keysPath).rev, 3);
  assert.deepEqual(readJson(...keysPath).slots.map((slot) => slot.id), ['main']);
  fails(box.run(['slot', 'remove', '--slot', 'guest']), /그런 칸이 없습니다/);
  fails(box.run(['slot', 'add', '--slot', 'x', '--scopes', 'work', ...FAST], { code: CODE }), /키 파일에 없는 범위/);
  fails(box.run(['slot', 'add', '--slot', 'x', '--scopes', 'me', '--iterations', '1000'], { code: CODE }), /--iterations/);
  fails(box.run(['slot', 'add', '--slot', 'Bad Name', '--scopes', 'me', ...FAST], { code: CODE }), /칸 이름은/);
  // 같은 코드로 다른 칸을 만들지 못한다(앞의 칸만 열리게 된다). 같은 칸을 같은 코드로 다시 만드는 것은 된다.
  fails(box.run(['slot', 'add', '--slot', 'twin', '--scopes', 'family', ...FAST], { code: CODE }), /이미 다른 칸\(main\)을 엽니다/);
  ok(box.run(['slot', 'add', '--slot', 'main', '--scopes', 'me,family', ...FAST], { code: CODE }));
  assert.deepEqual(readJson(...keysPath).slots.map((slot) => slot.id), ['main']);

  // 횟수를 정하지 않으면 기본값(60만 번)을 쓴다.
  ok(box.run(['slot', 'add', '--slot', 'slow', '--scopes', 'me'], { code: 'seal-test-code-not-real-4' }));
  assert.equal(readJson(...keysPath).slots.find((slot) => slot.id === 'slow').iterations, 600000);
});

test('공유 주소용 칸: 코드를 만들어 키 파일에만 두고, 주소를 알려 준다', async (t) => {
  const box = start(t, 'me,family,trip');
  const SITE = ['--site', 'https://example.test'];
  const LINK = ['slot', 'add', '--slot', 'trip', '--scopes', 'trip', '--link', ...SITE];
  const keysPath = [box.repo, 'vault', 'keys.json'];
  const made = ok(box.run(LINK));
  const code = /https:\/\/example\.test\/vault\/#k=([0-9a-f]{32})\n/.exec(made.out)[1];
  assert.match(made.out, /이 주소를 가진 사람은 trip 범위를 엽니다/);
  // 코드는 키 파일에만 있다. 공개 파일에는 없다.
  assert.deepEqual(readJson(box.keys).links, { trip: code });
  assert.ok(!Object.values(snapshot(box.repo)).join('\n').includes(code), 'published files hold the link code');
  // 그 코드는 trip만 연다. 무작위 코드라 반복 횟수는 가장 낮은 값을 쓴다.
  const opened = await Core.openKeys(code, readJson(...keysPath));
  assert.equal(opened.slot, 'trip');
  assert.deepEqual(Object.keys(opened.keys), ['trip']);
  assert.equal(readJson(...keysPath).slots.find((slot) => slot.id === 'trip').iterations, Core.MIN_ITERATIONS);

  // 봉인하면 주소를 보는 명령만 알려 준다. 주소는 link가 한 줄로 내놓는다.
  const sealed = ok(box.run(['seal', '--scope', 'trip', '--title', '같이 보는 일정', '--site-path', '/two.html', path.join(SRC, 'two.html')]));
  const id = sealedId(sealed);
  assert.ok(sealed.out.includes(`공유 주소 보기: node scripts/vault_seal.mjs link --slot trip --id ${id}\n`));
  assert.ok(!sealed.out.includes(code));
  assert.equal(ok(box.run(['link', '--slot', 'trip', '--id', id, ...SITE])).out, `https://example.test/vault/?p=${id}#k=${code}\n`);
  assert.equal(ok(box.run(['link', '--slot', 'trip', '--site', 'https://example.test/sub'])).out, `https://example.test/sub/vault/#k=${code}\n`);
  // 사이트 주소를 모르면 뒷부분만 적는다.
  const bare = ok(box.run(['link', '--slot', 'trip']));
  assert.equal(bare.out, `vault/#k=${code}\n`);
  assert.match(bare.err, /사이트 주소를 몰라/);
  assert.match(ok(box.run(['verify'])).out, /문제 0개/);

  // 다른 범위의 페이지, 공유 주소용이 아닌 칸, 나만 보는 범위는 거절한다.
  const mine = sealedId(ok(box.run(['seal', '--scope', 'me', '--title', '내 것', '--site-path', '/one/index.html', PAGE_ONE])));
  fails(box.run(['link', '--slot', 'trip', '--id', mine, ...SITE]), /범위\(me\)를 열지 않습니다/);
  fails(box.run(['link', '--slot', 'main', ...SITE]), /공유 주소용 칸이 아닙니다/);
  fails(box.run(['slot', 'add', '--slot', 'mine', '--scopes', 'me,trip', '--link', ...SITE]), /me 범위는 공유 주소용 칸에 넣을 수 없습니다/);
  fails(box.run(['slot', 'add', '--slot', 'x', '--scopes', 'trip', '--link', ...SITE], { code: CODE }), /같이 쓸 수 없습니다/, 2);
  fails(box.run(['link', '--slot', 'trip', '--site', 'ftp://example.test']), /--site는/);
  assert.deepEqual(readJson(...keysPath).slots.map((slot) => slot.id), ['main', 'trip']);

  // 다시 만들면 새 주소가 나오고 예전 주소는 지금의 칸을 열지 못한다. init은 링크를 건드리지 않는다.
  const next = /#k=([0-9a-f]{32})\n/.exec(ok(box.run(LINK)).out)[1];
  assert.notEqual(next, code);
  await assert.rejects(Core.openKeys(code, readJson(...keysPath)), (error) => error.code === 'code');
  ok(box.run(['init', '--scopes', 'work']));
  assert.deepEqual(readJson(box.keys).links, { trip: next });

  // 범위 키를 바꾸면 주소도 버린다. 다시 만드는 명령에 --link가 붙는다.
  const rotated = ok(box.run(['rotate', '--scope', 'trip']));
  assert.match(rotated.out, /slot add --slot trip --scopes trip --link\n/);
  assert.match(rotated.out, /slot add --slot main --scopes family,me,trip\n/);
  assert.equal(readJson(box.keys).links, undefined);
  fails(box.run(['link', '--slot', 'trip', ...SITE]), /공유 주소용 칸이 아닙니다/);

  // 직접 정한 코드로 바꾸거나 칸을 지우면 키 파일의 링크 코드도 없어진다.
  ok(box.run(LINK));
  assert.deepEqual(Object.keys(readJson(box.keys).links), ['trip']);
  ok(box.run(['slot', 'add', '--slot', 'trip', '--scopes', 'trip', ...FAST], { code: OTHER_CODE }));
  assert.equal(readJson(box.keys).links, undefined);
  ok(box.run(LINK));
  ok(box.run(['slot', 'remove', '--slot', 'trip']));
  assert.equal(readJson(box.keys).links, undefined);

  // 금고를 되돌려 코드가 맞지 않게 되면 열리지 않는 주소를 내놓지 않고, verify가 알려 준다.
  ok(box.run(LINK));
  const before = fs.readFileSync(path.join(...keysPath), 'utf8');
  ok(box.run(LINK));
  fs.writeFileSync(path.join(...keysPath), before);
  fails(box.run(['link', '--slot', 'trip', ...SITE]), /맞지 않습니다/);
  assert.match(fails(box.run(['verify']), /확인에 실패했습니다/).out, /칸 trip: 키 파일의 공유 주소용 코드로 열리지 않습니다/);
});

test('열쇠 칸 만료일(--expires): 설정·목록·만료 거절이 동작한다', async (t) => {
  const box = start(t, 'me,family,trip');
  const SITE = ['--site', 'https://example.test'];
  const keysPath = [box.repo, 'vault', 'keys.json'];

  const added = ok(box.run(['slot', 'add', '--slot', 'trip', '--scopes', 'trip', '--link', '--expires', '7d', ...SITE]));
  assert.match(added.out, /만료: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/);
  const slot = readJson(...keysPath).slots.find((entry) => entry.id === 'trip');
  assert.match(slot.expires, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  const delta = Date.parse(slot.expires) - Date.now();
  assert.ok(delta > 6 * 86400_000 && delta <= 7 * 86400_000 + 5000);
  assert.match(ok(box.run(['slot', 'list'])).out, /trip\ttrip\t100000회\t만료:/);
  assert.match(ok(box.run(['link', '--slot', 'trip', ...SITE])).err, /만료:/);

  // 과거 날짜나 잘못된 형식은 거절한다.
  fails(box.run(['slot', 'add', '--slot', 'bad1', '--scopes', 'trip', '--link', '--expires', '2020-01-01']), /지금보다 뒤/);
  fails(box.run(['slot', 'add', '--slot', 'bad2', '--scopes', 'trip', '--link', '--expires', '2099-02-30']), /날짜가 올바르지/);
  fails(box.run(['slot', 'add', '--slot', 'bad3', '--scopes', 'trip', '--link', '--expires', 'tomorrow']), /YYYY-MM-DD/);

  // 만료된 칸을 만들면(과거 시각으로 서명) link는 거절하고, slot list는 만료됨으로 보이고, verify는 경고한다.
  const expiredSlot = await Core.createSlot(
    readJson(box.keys).links.trip,
    'trip',
    { trip: { kid: 1, key: Core.fromBase64(privateKeys(box).trip.key) } },
    { iterations: Core.MIN_ITERATIONS, expires: '2020-01-01T00:00:00Z' },
  );
  const file = readJson(...keysPath);
  file.slots = file.slots.map((entry) => (entry.id === 'trip' ? expiredSlot : entry));
  fs.writeFileSync(path.join(...keysPath), JSON.stringify(file, null, 1));

  assert.match(ok(box.run(['slot', 'list'])).out, /trip\ttrip\t100000회\t만료됨:2020-01-01T00:00:00Z/);
  fails(box.run(['link', '--slot', 'trip', ...SITE]), /만료되었습니다/);
  const verified = ok(box.run(['verify']));
  assert.match(verified.err, /공유 주소가 만료되었습니다/);
});

test('코드는 파일이나 환경 변수로 받고, 받을 길이 없으면 멈춘다', async (t) => {
  const box = sandbox(t);
  ok(box.run(['init', '--scopes', 'me']));
  fails(box.run(['slot', 'add', '--slot', 'a', '--scopes', 'me', ...FAST]), /코드를 넣을 방법이 없습니다/);
  fails(box.run(['slot', 'add', '--slot', 'a', '--scopes', 'me', ...FAST], { code: '   ' }), /코드가 비어 있습니다/);

  const codeFile = path.join(box.dir, 'code.txt');
  fs.writeFileSync(codeFile, `  ${CODE}\n`);
  ok(box.run(['slot', 'add', '--slot', 'a', '--scopes', 'me', ...FAST, '--code-file', codeFile]));
  assert.equal((await Core.openKeys(CODE, readJson(box.repo, 'vault', 'keys.json'))).slot, 'a');
  fs.writeFileSync(codeFile, 'two\nlines\n');
  fails(box.run(['slot', 'add', '--slot', 'b', '--scopes', 'me', ...FAST, '--code-file', codeFile]), /한 줄이어야 합니다/);
  fails(box.run(['slot', 'add', '--slot', 'b', '--scopes', 'me', ...FAST, '--code-file', path.join(box.dir, 'none.txt')]), /코드 파일을 읽을 수 없습니다/);

  // 약해 보이는 코드는 막지 않고 알려 준다. 코드 자체는 화면에 내지 않는다.
  const weak = ok(box.run(['slot', 'add', '--slot', 'weak', '--scopes', 'me', ...FAST], { code: '8251' }));
  assert.match(weak.err, /코드가 짧거나 단순해 보입니다/);
  assert.ok(!(weak.out + weak.err).includes('8251'));
  const strong = ok(box.run(['slot', 'add', '--slot', 'strong', '--scopes', 'me', ...FAST], { code: 'k3v9-xq2m-7dpw-hz4t' }));
  assert.equal(strong.err, '');
});

test('터미널에서 받는 코드는 화면에 되돌려 쓰지 않는다', async () => {
  const { promptHidden } = await import(new URL('../scripts/vault_seal.mjs?lib', import.meta.url));
  const terminal = () => {
    const input = new EventEmitter();
    const modes = [];
    Object.assign(input, { setRawMode: (on) => modes.push(on), resume() {}, pause() {}, setEncoding() {} });
    const written = [];
    return { input, output: { write: (text) => written.push(text) }, modes, written };
  };

  let io = terminal();
  let pending = promptHidden('코드: ', io);
  io.input.emit('data', 'ab');
  io.input.emit('data', 'x\u007f'); // 한 글자 지우기
  io.input.emit('data', '\u001b[A'); // 화살표 키
  io.input.emit('data', 'c한\rleft-over');
  assert.equal(await pending, 'abc한');
  assert.deepEqual(io.written, ['코드: ', '\n']);
  assert.deepEqual(io.modes, [true, false]);
  assert.equal(io.input.listenerCount('data'), 0);

  io = terminal();
  pending = promptHidden('코드: ', io);
  io.input.emit('data', 'abc\u0003');
  await assert.rejects(pending, /취소했습니다/);
  assert.deepEqual(io.written, ['코드: ', '\n']);
  assert.deepEqual(io.modes, [true, false]);
});

test('짧거나 단순한 코드를 알아본다', async () => {
  const { looksWeak } = await import(new URL('../scripts/vault_seal.mjs?lib', import.meta.url));
  for (const code of ['8251', '000000000000000000', '20301231', 'abcdefgh', 'qwerty123', 'correct horse battery']) {
    assert.equal(looksWeak(code), true, code);
  }
  for (const code of ['k3v9xq2m7dpw', 'k3v9-xq2m-7dpw-hz4t', 'ember quartz violin harbor', '등대 호두 자전거 구름 연필']) {
    assert.equal(looksWeak(code), false, code);
  }
});

test('저장소가 추적 중인 평문은 --allow-tracked 없이는 봉인하지 않는다', { skip: !HAS_GIT && 'git이 없다' }, (t) => {
  const box = start(t);
  assert.equal(spawnSync('git', ['init', '-q', box.repo], { stdio: 'ignore' }).status, 0);
  fs.mkdirSync(path.join(box.repo, 'trip'));
  const tracked = path.join(box.repo, 'trip', 'plan.html');
  const untracked = path.join(box.repo, 'trip', 'draft.html');
  for (const file of [tracked, untracked]) fs.writeFileSync(file, '<!doctype html><title>t</title><p>plain-text-marker</p><a href="next.html">다음</a>');
  assert.equal(spawnSync('git', ['-C', box.repo, 'add', 'trip/plan.html'], { stdio: 'ignore' }).status, 0);

  const refused = fails(box.run(['seal', '--scope', 'me', '--title', '계획', tracked]), /이미 공개돼 있습니다[\s\S]*--allow-tracked/);
  assert.equal(refused.out, '');
  assert.ok(!fs.existsSync(path.join(box.repo, 'vault', 'b')));
  fails(box.run(['data', '--scope', 'me', '--out', 'data/x.enc.json', tracked]), /이미 공개돼 있습니다/);

  const allowed = ok(box.run(['seal', '--scope', 'me', '--title', '계획', '--allow-tracked', tracked]));
  assert.match(allowed.out, /git rm -- trip\/plan\.html/);
  assert.match(allowed.out, /이전 커밋에는 평문이 그대로 남습니다/);

  // 추적하지 않는 파일은 그냥 봉인한다. 사이트 주소는 저장소 안의 자리에서 정한다.
  const draft = ok(box.run(['seal', '--scope', 'me', '--title', '초안', untracked]));
  assert.doesNotMatch(draft.out, /git rm/);
  assert.equal(files(path.join(box.repo, 'vault', 'b')).length, 2);
});

test('묶지 못한 것과 잠긴 주소에서 달라지는 것을 알려 준다', async (t) => {
  const box = start(t);
  const site = path.join(box.dir, 'site');
  fs.mkdirSync(path.join(site, 'deep'), { recursive: true });
  fs.writeFileSync(path.join(site, 'shared.js'), 'window.shared = 1;\n');
  fs.writeFileSync(path.join(site, 'deep', 'page.html'), [
    '<!doctype html><html><head><title>w</title>',
    '<link rel="stylesheet" href="https://cdn.example/x.css">',
    '<link rel="preload" as="script" href="/shared.js?v=3" />',
    '<script src="https://cdn.example/lib.js"></script>',
    '<script src="/shared.js"></script>',
    '<script src="missing.js"></script>',
    '</head><body>',
    '<img src="photo.jpg" alt="">',
    '<a href="?tab=2">탭</a> <a href="#top">위로</a> <a href="mailto:someone@example.com">메일</a>',
    '<script>fetch("data.json"); navigator.serviceWorker.register("sw.js");</script>',
    '</body></html>',
  ].join('\n'));
  const sealed = ok(box.run(['seal', '--scope', 'me', '--title', '경고', '--site-path', '/deep/page.html', path.join(site, 'deep', 'page.html')]));
  assert.match(sealed.err, /외부에서 불러오는 자원 2개는 그대로 둡니다: https:\/\/cdn\.example\/lib\.js, https:\/\/cdn\.example\/x\.css/);
  assert.match(sealed.err, /묶음에 넣지 않은 파일 2개는 공개 주소에서 그대로 불러옵니다\(잠기지 않습니다\): \/deep\/missing\.js, \/deep\/photo\.jpg/);
  assert.match(sealed.err, /스크립트 파일을 찾지 못해 주소만 고쳤습니다: missing\.js/);
  assert.match(sealed.err, /상대 주소로 fetch합니다/);
  assert.match(sealed.err, /서비스 워커를 등록하는 코드가 있습니다/);
  assert.match(sealed.err, /질의만 바꾸는 링크/);

  const html = await Core.decryptPage(await scopeKey(box, 'me'), readJson(box.repo, 'vault', 'b', `${sealedId(sealed)}.enc.json`), sealedId(sealed));
  assert.ok(html.includes('<script src="https://cdn.example/lib.js"></script>'));
  assert.ok(html.includes('<link rel="stylesheet" href="https://cdn.example/x.css">'));
  // 사이트 루트 기준 주소의 파일도 --site-path로 루트를 알면 묶는다. 미리 받으라는 표시는 뺀다(공개 주소를 다시 부르지 않게).
  assert.ok(html.includes('window.shared = 1;'));
  assert.ok(!html.includes('preload') && !html.includes('shared.js'));
  assert.ok(html.includes('<script src="/deep/missing.js"></script>'));
  assert.ok(html.includes('<img src="/deep/photo.jpg" alt="">'));
  assert.ok(html.includes('<a href="?tab=2">탭</a> <a href="#top">위로</a> <a href="mailto:someone@example.com">메일</a>'));
});

test('verify가 상한 금고를 알아챈다', (t) => {
  const box = start(t);
  const id = sealedId(ok(box.run(['seal', '--scope', 'me', '--title', '확인용제목', '--site-path', '/two.html', path.join(SRC, 'two.html')])));
  const bundle = path.join(box.repo, 'vault', 'b', `${id}.enc.json`);
  const good = fs.readFileSync(bundle, 'utf8');
  const report = (args = [], options = {}) => {
    const result = box.run(['verify', ...args], options);
    assert.ok(!(result.out + result.err).includes('확인용제목'), 'verify does not print titles');
    return result;
  };
  assert.match(ok(report()).out, /문제 0개/);

  // 암호문 한 글자를 고친 묶음.
  const envelope = JSON.parse(good);
  envelope.data = (envelope.data[0] === 'A' ? 'B' : 'A') + envelope.data.slice(1);
  fs.writeFileSync(bundle, JSON.stringify(envelope));
  let result = fails(report(), /확인에 실패했습니다/);
  assert.match(result.out, /문제 1개\n {2}- 묶음 [0-9a-f]+: 키 파일로 풀리지 않습니다/);

  // 다른 이름으로 옮겨 놓은 묶음.
  fs.rmSync(bundle);
  fs.writeFileSync(path.join(box.repo, 'vault', 'b', 'movedpage00001.enc.json'), good);
  result = fails(report());
  assert.match(result.out, /문제 2개/);
  assert.match(result.out, /묶음 movedpage00001: 키 파일로 풀리지 않습니다/);
  assert.match(result.out, new RegExp(`목록의 ${id}: 묶음 파일이 없습니다`));
  fs.renameSync(path.join(box.repo, 'vault', 'b', 'movedpage00001.enc.json'), bundle);

  // 묶음 폴더의 다른 파일, 맞지 않는 코드, 없는 데이터 파일.
  fs.writeFileSync(path.join(box.repo, 'vault', 'b', 'notes.txt'), 'x');
  assert.match(fails(report()).out, /묶음 폴더에 다른 파일이 있습니다: notes\.txt/);
  fs.rmSync(path.join(box.repo, 'vault', 'b', 'notes.txt'));
  assert.match(fails(report([], { code: OTHER_CODE })).out, /주어진 코드로 열리는 칸이 없습니다/);
  // --with-code는 코드를 받아야 한다. 받을 길이 없으면(터미널이 아니면) 멈춘다.
  fails(report(['--with-code']), /코드를 넣을 방법이 없습니다/);
  assert.match(ok(report(['--with-code'], { code: CODE })).out, /코드가 여는 칸: main/);
  assert.match(fails(report(['data/none.enc.json'])).out, /데이터 data\/none\.enc\.json: 키 파일로 풀리지 않습니다/);
  assert.match(ok(report([], { code: CODE })).out, /문제 0개/);
});

test('rotate: 범위 키를 바꾸고 그 범위만 다시 암호화한다', async (t) => {
  const box = start(t);
  ok(box.run(['slot', 'add', '--slot', 'guest', '--scopes', 'family', ...FAST], { code: OTHER_CODE }));
  const mine = sealedId(ok(box.run(['seal', '--scope', 'me', '--title', '내 것', '--site-path', '/one/index.html', PAGE_ONE])));
  const shared = sealedId(ok(box.run(['seal', '--scope', 'family', '--title', '같이 보는 것', '--site-path', '/two.html', path.join(SRC, 'two.html')])));
  ok(box.run(['data', '--scope', 'me', '--out', 'data/sample.enc.json', path.join(SRC, 'sample.json')]));
  const before = snapshot(box.repo);
  const oldKeys = privateKeys(box);
  const oldKey = await scopeKey(box, 'me');

  // 풀리지 않는 묶음이 있으면 아무것도 바꾸지 않는다.
  const bundle = path.join(box.repo, 'vault', 'b', `${mine}.enc.json`);
  const damaged = JSON.parse(before[`vault/b/${mine}.enc.json`]);
  damaged.data = (damaged.data[0] === 'A' ? 'B' : 'A') + damaged.data.slice(1);
  fs.writeFileSync(bundle, JSON.stringify(damaged));
  fails(box.run(['rotate', '--scope', 'me']), /바꾼 것이 없습니다/);
  assert.deepEqual(privateKeys(box), oldKeys);
  fs.writeFileSync(bundle, before[`vault/b/${mine}.enc.json`]);
  assert.deepEqual(snapshot(box.repo), before);

  const rotated = ok(box.run(['rotate', '--scope', 'me']));
  assert.match(rotated.out, /범위 me의 키를 바꿨습니다\(키 번호 2\)\. 묶음 1개/);
  assert.match(rotated.out, /node scripts\/vault_seal\.mjs slot add --slot main --scopes family,me/);
  assert.doesNotMatch(rotated.out, /--slot guest/);
  const newKeys = privateKeys(box);
  assert.equal(newKeys.me.kid, 2);
  assert.notEqual(newKeys.me.key, oldKeys.me.key);
  assert.deepEqual(newKeys.family, oldKeys.family);

  // 그 범위의 묶음과 목록은 새 키로만 풀린다. 다른 범위의 파일은 그대로다.
  const after = snapshot(box.repo);
  const envelope = readJson(bundle);
  assert.equal(envelope.kid, 2);
  assert.ok((await Core.decryptPage(await scopeKey(box, 'me'), envelope, mine)).includes('fixture-marker-me-0001'));
  await assert.rejects(Core.decryptPage(oldKey, envelope, mine));
  assert.equal(readJson(box.repo, 'vault', 'index.enc.json').lists.me.kid, 2);
  assert.equal(after[`vault/b/${shared}.enc.json`], before[`vault/b/${shared}.enc.json`]);
  assert.equal(JSON.stringify(readJson(box.repo, 'vault', 'index.enc.json').lists.family), JSON.stringify(JSON.parse(before['vault/index.enc.json']).lists.family));
  assert.equal(ok(box.run(['list'])).out, `family\t${shared}\t같이 보는 것\nme\t${mine}\t내 것\n`);

  // 예전 키를 감싸던 칸에서는 그 범위가 빠진다. 칸을 다시 만들면 새 키가 열린다.
  const keysPath = [box.repo, 'vault', 'keys.json'];
  assert.deepEqual(readJson(...keysPath).slots.map((slot) => [slot.id, Object.keys(slot.keys)]), [['main', ['family']], ['guest', ['family']]]);
  assert.match(ok(box.run(['verify'])).out, /문제 0개/);
  // data로 봉인한 파일은 도구가 자리를 모르므로 그대로 남는다. verify에 경로를 주면 걸린다.
  assert.match(fails(box.run(['verify', 'data/sample.enc.json'])).out, /데이터 data\/sample\.enc\.json: 키 파일로 풀리지 않습니다/);
  ok(box.run(['slot', 'add', '--slot', 'main', '--scopes', 'family,me', ...FAST], { code: CODE }));
  const opened = await Core.openKeys(CODE, readJson(...keysPath));
  assert.equal(opened.keys.me.kid, 2);
  assert.ok((await Core.decryptPage(opened.keys.me.key, envelope, mine)).includes('fixture-marker-me-0001'));
  assert.match(ok(box.run(['verify'], { code: CODE })).out, /문제 0개/);

  // 그 범위만 여는 칸은 범위가 빠지면 없어진다.
  ok(box.run(['rotate', '--scope', 'family']));
  assert.deepEqual(readJson(...keysPath).slots.map((slot) => [slot.id, Object.keys(slot.keys)]), [['main', ['me']]]);
  fails(box.run(['rotate', '--scope', 'work']), /키 파일에 없는 범위/);
});

test('data: JSON 파일 하나를 사이트 경로에 묶어 봉인한다', async (t) => {
  const box = start(t);
  const source = path.join(SRC, 'sample.json');
  ok(box.run(['data', '--scope', 'family', '--out', '/data/sample.enc.json', source]));
  const target = path.join(box.repo, 'data', 'sample.enc.json');
  const key = await scopeKey(box, 'family');
  assert.deepEqual(await Core.decryptEnvelope(key, readJson(target), 'data/sample.enc.json'), readJson(source));
  await assert.rejects(Core.decryptEnvelope(key, readJson(target), 'data/other.enc.json'), (error) => error.code === 'damaged');

  const first = fs.readFileSync(target, 'utf8');
  assert.match(ok(box.run(['data', '--scope', 'family', '--out', 'data/sample.enc.json', source])).out, /바뀐 것이 없습니다/);
  assert.equal(fs.readFileSync(target, 'utf8'), first);
  assert.match(ok(box.run(['verify', 'data/sample.enc.json'])).out, /데이터 1개 · 문제 0개/);

  fails(box.run(['data', '--scope', 'family', '--out', 'vault/keys.json', source]), /vault\/ 아래는/);
  fails(box.run(['data', '--scope', 'family', '--out', '../outside.json', source]), /--out/, 2);
  fails(box.run(['data', '--scope', 'work', '--out', 'data/x.enc.json', source]), /키 파일에 없는 범위/);
  const list = path.join(box.dir, 'list.json');
  fs.writeFileSync(list, '[1, 2]');
  fails(box.run(['data', '--scope', 'family', '--out', 'data/x.enc.json', list]), /맨 위는 객체여야 합니다/);
  // 범위 키 파일 자체나 키 파일 모양의 복사본은 데이터로 봉인할 수 없다.
  fails(box.run(['data', '--scope', 'me', '--out', 'data/config.json', box.keys]), /범위 키 파일 자체는/);
  const copiedKeys = path.join(box.dir, 'copied-keys.json');
  fs.copyFileSync(box.keys, copiedKeys);
  fails(box.run(['data', '--scope', 'me', '--out', 'data/config.json', copiedKeys]), /범위 키 파일 형식의 JSON은/);
  assert.deepEqual(files(box.repo), ['data/sample.enc.json', 'vault/keys.json']);
});

test('사용법이 틀리면 2로 끝나고 아무것도 쓰지 않는다', (t) => {
  const box = sandbox(t);
  fails(box.run([]), null, 2);
  fails(box.run(['unknown']), /모르는 명령입니다/, 2);
  fails(box.run(['init', '--nope']), /모르는 옵션입니다/, 2);
  fails(box.run(['init', '--scopes']), /--scopes에 값이 없습니다/, 2);
  ok(box.run(['init']));
  fails(box.run(['seal', '--scope', 'me', PAGE_ONE]), /--title/, 2);
  fails(box.run(['seal', '--title', 't', PAGE_ONE]), /--scope/, 2);
  fails(box.run(['seal', '--scope', 'me', '--title', 't']), /파일을 정해 주세요/, 2);
  fails(box.run(['seal', '--scope', 'me', '--title', 't', '--id', 'BAD', PAGE_ONE]), /--id/);
  fails(box.run(['seal', '--scope', 'me', '--title', 't', path.join(box.dir, 'none.html')]), /파일이 없습니다/);
  fails(box.run(['slot', 'rename', '--slot', 'a']), /add, remove, revoke, list/, 2);
  assert.match(ok(box.run(['--help'])).out, /사용법/);
  assert.deepEqual(files(box.repo), []);
});
