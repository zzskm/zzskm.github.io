// 잠금 공용 모듈의 형식과 암호(vault/vault-core.js). 브라우저가 쓰는 파일을 그대로 불러 Node의 WebCrypto로 돌린다.
// 여기 나오는 코드와 키는 모두 테스트용이다. 실제 금고의 것이 아니다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Core = require('../vault/vault-core.js');
const FIXTURE_DIR = new URL('./fixtures/vault/', import.meta.url);
const readJson = (relative) => JSON.parse(readFileSync(new URL(relative, FIXTURE_DIR), 'utf8'));

const FAST = { iterations: Core.MIN_ITERATIONS };
const rawKey = () => Core.randomBytes(Core.KEY_BYTES);
const both = (raw) => Core.importScopeKey(raw, { usages: ['encrypt', 'decrypt'] });
const rejectsWith = (promise, code) => assert.rejects(promise, (error) => error instanceof Core.VaultError && error.code === code);
const throwsWith = (fn, code) => assert.throws(fn, (error) => error instanceof Core.VaultError && error.code === code);

test('봉투는 같은 키와 같은 이름으로만 풀린다', async () => {
  const key = await both(rawKey());
  const target = { scope: 'me', kid: 1, name: Core.bundleName('abcdef012345') };
  const envelope = await Core.encryptEnvelope(key, target, { type: 'page', html: '<p>가나다</p>' });
  assert.deepEqual(Object.keys(envelope), ['v', 'alg', 'scope', 'kid', 'iv', 'data']);
  assert.equal(envelope.v, 2);
  assert.equal(envelope.alg, 'A256GCM');
  assert.deepEqual(await Core.decryptEnvelope(key, envelope, target.name), { type: 'page', html: '<p>가나다</p>' });
  assert.equal(await Core.decryptPage(key, envelope, 'abcdef012345'), '<p>가나다</p>');

  // 다른 키, 다른 자리(파일 이름을 바꿔 놓음), 범위나 키 번호를 고쳐 쓴 봉투는 모두 거절한다.
  await rejectsWith(Core.decryptEnvelope(await both(rawKey()), envelope, target.name), 'damaged');
  await rejectsWith(Core.decryptEnvelope(key, envelope, Core.bundleName('abcdef012346')), 'damaged');
  await rejectsWith(Core.decryptEnvelope(key, envelope, Core.INDEX_NAME), 'damaged');
  await rejectsWith(Core.decryptEnvelope(key, { ...envelope, scope: 'family' }, target.name), 'damaged');
  await rejectsWith(Core.decryptEnvelope(key, { ...envelope, kid: 2 }, target.name), 'damaged');
});

test('고쳐 쓴 암호문과 틀린 모양을 거절한다', async () => {
  const key = await both(rawKey());
  const name = 'data/sample.enc.json';
  const envelope = await Core.encryptEnvelope(key, { scope: 'me', kid: 1, name }, { a: 1 });
  const bytes = Core.fromBase64(envelope.data);
  bytes[3] ^= 1;
  await rejectsWith(Core.decryptEnvelope(key, { ...envelope, data: Core.toBase64(bytes) }, name), 'damaged');
  const iv = Core.fromBase64(envelope.iv);
  iv[0] ^= 1;
  await rejectsWith(Core.decryptEnvelope(key, { ...envelope, iv: Core.toBase64(iv) }, name), 'damaged');

  await rejectsWith(Core.decryptEnvelope(key, { ...envelope, v: 1 }, name), 'format');
  await rejectsWith(Core.decryptEnvelope(key, { ...envelope, v: 3 }, name), 'format');
  await rejectsWith(Core.decryptEnvelope(key, { ...envelope, alg: 'A128GCM' }, name), 'format');
  await rejectsWith(Core.decryptEnvelope(key, { ...envelope, scope: '../x' }, name), 'damaged');
  await rejectsWith(Core.decryptEnvelope(key, { ...envelope, kid: 0 }, name), 'damaged');
  await rejectsWith(Core.decryptEnvelope(key, { ...envelope, kid: '1' }, name), 'damaged');
  await rejectsWith(Core.decryptEnvelope(key, { ...envelope, iv: envelope.iv.slice(4) }, name), 'damaged');
  await rejectsWith(Core.decryptEnvelope(key, { ...envelope, data: '' }, name), 'damaged');
  await rejectsWith(Core.decryptEnvelope(key, null, name), 'damaged');
  await rejectsWith(Core.decryptEnvelope(key, [envelope], name), 'damaged');
  await rejectsWith(Core.decryptEnvelope(key, envelope, '../vault/keys.json'), 'args');
});

test('base64는 형식이 조금만 달라도 거절한다', () => {
  assert.deepEqual([...Core.fromBase64('AQID')], [1, 2, 3]);
  assert.equal(Core.toBase64(new Uint8Array([1, 2, 3, 4])), 'AQIDBA==');
  for (const bad of ['AQID ', 'AQI', 'AQ=D', 'AQID\n', 'A-ID', 'AQIDBA=', 42, null, undefined]) throwsWith(() => Core.fromBase64(bad), 'damaged');
  throwsWith(() => Core.fromBase64('AQID', 4), 'damaged');
  // 큰 묶음(수백 KB)도 조각 경계에서 어긋나지 않는다.
  const big = Uint8Array.from({ length: 200001 }, (_, i) => (i * 131 + (i >> 8)) & 0xff);
  assert.deepEqual(Core.fromBase64(Core.toBase64(big)), big);
});

test('IV는 암호화할 때마다 새로 뽑는다', async () => {
  const key = await both(rawKey());
  const target = { scope: 'me', kid: 1, name: Core.INDEX_NAME };
  const seen = new Set();
  for (let i = 0; i < 64; i += 1) seen.add((await Core.encryptEnvelope(key, target, { pages: [] })).iv);
  assert.equal(seen.size, 64);
});

test('채움이 작은 크기 차이를 가린다', async () => {
  const key = await both(rawKey());
  const target = { scope: 'me', kid: 1, name: Core.bundleName('abcdef012345') };
  const size = async (html, block) => Core.fromBase64((await Core.encryptEnvelope(key, target, { type: 'page', html }, { block })).data).length;
  // 같은 블록 안의 차이는 보이지 않는다. 블록을 넘으면 한 블록만큼 커진다.
  assert.equal(await size('a', Core.PAD_PAGE), await size('a'.repeat(5000), Core.PAD_PAGE));
  assert.equal(await size('a', Core.PAD_PAGE), Core.PAD_PAGE + 16);
  assert.equal(await size('a'.repeat(9000), Core.PAD_PAGE), 2 * Core.PAD_PAGE + 16);
  assert.equal(await size('a'), Core.PAD_DATA + 16);
  // 채운 공백은 풀 때 사라진다.
  const envelope = await Core.encryptEnvelope(key, target, { type: 'page', html: 'x' }, { block: Core.PAD_PAGE });
  assert.deepEqual(await Core.decryptEnvelope(key, envelope, target.name), { type: 'page', html: 'x' });
});

test('열쇠 칸: 맞는 코드만 범위 키를 푼다', async () => {
  const me = rawKey();
  const family = rawKey();
  const slot = await Core.createSlot('correct horse 배터리', 'owner', { me: { kid: 1, key: me }, family: { kid: 3, key: family } }, FAST);
  assert.deepEqual(Object.keys(slot), ['id', 'kdf', 'iterations', 'salt', 'keys']);
  assert.deepEqual(Object.keys(slot.keys), ['family', 'me']);
  assert.equal(slot.kdf, 'PBKDF2-SHA256');

  const opened = await Core.openSlot('correct horse 배터리', slot, { extractable: true });
  assert.equal(opened.me.kid, 1);
  assert.equal(opened.family.kid, 3);
  assert.deepEqual(new Uint8Array(await crypto.subtle.exportKey('raw', opened.me.key)), me);
  assert.deepEqual(new Uint8Array(await crypto.subtle.exportKey('raw', opened.family.key)), family);

  await rejectsWith(Core.openSlot('correct horse 배터리!', slot), 'code');
  await rejectsWith(Core.openSlot('', slot), 'args');
});

test('열쇠 칸에서 푼 키는 기본으로 꺼낼 수 없고 복호화만 한다', async () => {
  const slot = await Core.createSlot('code-for-test-only', 'owner', { me: { kid: 1, key: rawKey() } }, FAST);
  const { me } = await Core.openSlot('code-for-test-only', slot);
  assert.equal(me.key.extractable, false);
  assert.deepEqual(me.key.usages, ['decrypt']);
  await assert.rejects(crypto.subtle.exportKey('raw', me.key));
});

test('코드는 NFC로 맞추고 앞뒤 공백을 뗀다', async () => {
  const nfc = '한글 code'; // "한글 code"
  const nfd = nfc.normalize('NFD');
  assert.notEqual(nfc, nfd);
  assert.equal(Core.normalizeCode(`  ${nfd}\n`), nfc);
  const slot = await Core.createSlot(`  ${nfd} `, 'owner', { me: { kid: 1, key: rawKey() } }, FAST);
  assert.ok(await Core.openSlot(nfc, slot));
  // 가운데 공백은 코드의 일부다.
  await rejectsWith(Core.openSlot('한글code', slot), 'code');
  throwsWith(() => Core.normalizeCode('   '), 'args');
  throwsWith(() => Core.normalizeCode(1234), 'args');
});

test('칸을 다른 칸이나 다른 범위로 옮겨 놓으면 풀리지 않는다', async () => {
  const slot = await Core.createSlot('code-for-test-only', 'owner', { me: { kid: 1, key: rawKey() }, family: { kid: 1, key: rawKey() } }, FAST);
  await rejectsWith(Core.openSlot('code-for-test-only', { ...slot, id: 'guest' }), 'code');
  // 가족 범위의 감싼 키를 me 자리에 넣어도 me 키가 되지 않는다.
  const swapped = { ...slot, keys: { me: slot.keys.family } };
  await rejectsWith(Core.openSlot('code-for-test-only', swapped), 'code');
  // 첫 키는 맞고 뒤의 키만 고쳐 쓴 칸은 상한 것으로 본다.
  const data = Core.fromBase64(slot.keys.me.data);
  data[0] ^= 1;
  const broken = { ...slot, keys: { ...slot.keys, me: { ...slot.keys.me, data: Core.toBase64(data) } } };
  await rejectsWith(Core.openSlot('code-for-test-only', broken), 'damaged');
});

test('반복 횟수는 범위 안의 값만 받는다', async () => {
  const keys = { me: { kid: 1, key: rawKey() } };
  await rejectsWith(Core.createSlot('code-for-test-only', 'owner', keys, { iterations: 1000 }), 'args');
  const slot = await Core.createSlot('code-for-test-only', 'owner', keys, FAST);
  for (const iterations of [1000, Core.MIN_ITERATIONS - 1, Core.MAX_ITERATIONS + 1, 1e12, '600000', 600000.5, null]) {
    await rejectsWith(Core.openSlot('code-for-test-only', { ...slot, iterations }), 'format');
  }
  await rejectsWith(Core.openSlot('code-for-test-only', { ...slot, kdf: 'scrypt' }), 'format');
  await rejectsWith(Core.openSlot('code-for-test-only', { ...slot, salt: 'AQID' }), 'damaged');
  await rejectsWith(Core.openSlot('code-for-test-only', { ...slot, keys: {} }), 'damaged');
});

test('칸이 둘이면 코드마다 자기 칸의 범위만 연다', async () => {
  const me = rawKey();
  const family = rawKey();
  const file = {
    v: 1,
    slots: [
      await Core.createSlot('owner-code-for-test', 'owner', { me: { kid: 1, key: me }, family: { kid: 1, key: family } }, FAST),
      await Core.createSlot('family-code-for-test', 'family', { family: { kid: 1, key: family } }, FAST),
    ],
  };
  const owner = await Core.openKeys('owner-code-for-test', file);
  assert.equal(owner.slot, 'owner');
  assert.deepEqual(Object.keys(owner.keys).sort(), ['family', 'me']);
  const guest = await Core.openKeys('family-code-for-test', file, { extractable: true });
  assert.equal(guest.slot, 'family');
  assert.deepEqual(Object.keys(guest.keys), ['family']);
  assert.deepEqual(new Uint8Array(await crypto.subtle.exportKey('raw', guest.keys.family.key)), family);

  await rejectsWith(Core.openKeys('someone-else', file), 'code');
  await rejectsWith(Core.openKeys('owner-code-for-test', { v: 1, slots: [] }), 'code');
  await rejectsWith(Core.openKeys('owner-code-for-test', { ...file, v: 2 }), 'format');
  await rejectsWith(Core.openKeys('owner-code-for-test', { v: 1 }), 'damaged');
  // 뒤 칸이 틀린 모양이면 앞 칸이 열리는 코드여도 시작하지 않는다.
  await rejectsWith(Core.openKeys('owner-code-for-test', { v: 1, slots: [file.slots[0], { ...file.slots[1], iterations: 10 }] }), 'format');
  // 칸이 너무 많은 파일도 시작하지 않는다(틀린 코드는 칸마다 키 유도를 한 번씩 한다).
  const crowded = { v: 1, slots: Array.from({ length: Core.MAX_SLOTS + 1 }, () => file.slots[0]) };
  await rejectsWith(Core.openKeys('owner-code-for-test', crowded), 'damaged');
  assert.equal((await Core.openKeys('owner-code-for-test', { v: 1, slots: crowded.slots.slice(0, Core.MAX_SLOTS) })).slot, 'owner');

  // 가족 코드로 푼 키는 me 범위의 봉투를 풀지 못한다.
  const meKey = await both(me);
  const envelope = await Core.encryptEnvelope(meKey, { scope: 'me', kid: 1, name: Core.INDEX_NAME }, { pages: [] });
  await rejectsWith(Core.decryptEnvelope(guest.keys.family.key, envelope, Core.INDEX_NAME), 'damaged');
});

test('열쇠 판번호(rev)와 칸 만료일(expires)을 검사한다', async () => {
  const trip = rawKey();
  const future = '2099-12-31T14:59:59Z';
  const past = '2020-01-01T00:00:00Z';
  const active = await Core.createSlot('active-code-for-test', 'trip', { trip: { kid: 1, key: trip } }, { ...FAST, expires: future });
  assert.deepEqual(Object.keys(active), ['id', 'kdf', 'iterations', 'salt', 'expires', 'keys']);
  assert.equal(active.expires, future);

  const expired = await Core.createSlot('expired-code-for-test', 'old', { trip: { kid: 1, key: trip } }, { ...FAST, expires: past });
  const file = { v: 1, rev: 3, slots: [active, expired] };
  assert.equal(Core.readKeysRev(file), 3);
  assert.equal(Core.readKeysRev({ v: 1, slots: [] }), 1);
  for (const badRev of [0, -1, 1.5, '2', null]) throwsWith(() => Core.readKeysRev({ v: 1, rev: badRev, slots: [] }), 'damaged');

  const opened = await Core.openKeys('active-code-for-test', file);
  assert.equal(opened.rev, 3);
  assert.equal(opened.slot, 'trip');
  assert.equal(opened.salt, active.salt);
  assert.equal(opened.expires, future);
  assert.equal(opened.expiresAt, Date.parse(future));

  // 만료된 칸: 맞는 코드면 'expired', 틀린 코드면 'code'. ignoreExpiry면 푼다.
  await rejectsWith(Core.openKeys('expired-code-for-test', file), 'expired');
  await rejectsWith(Core.openKeys('wrong-code-for-test', file), 'code');
  const ignored = await Core.openKeys('expired-code-for-test', file, { ignoreExpiry: true });
  assert.equal(ignored.slot, 'old');

  // 공개 파일에서 만료일을 늘려 쓰거나 지우면 AAD가 달라져 풀리지 않는다.
  await rejectsWith(Core.openSlot('expired-code-for-test', { ...expired, expires: future }), 'code');
  const stripped = { ...expired };
  delete stripped.expires;
  await rejectsWith(Core.openSlot('expired-code-for-test', stripped), 'code');

  // 잘못된 만료일 형식은 거절한다.
  await rejectsWith(Core.createSlot('code-for-test', 'x', { trip: { kid: 1, key: trip } }, { ...FAST, expires: '2099-02-30T00:00:00Z' }), 'args');
  await rejectsWith(Core.openSlot('active-code-for-test', { ...active, expires: '2099-12-31' }), 'damaged');
});

test('목록과 묶음의 모양을 확인한다', async () => {
  const key = await both(rawKey());
  const target = { scope: 'me', kid: 1, name: Core.INDEX_NAME };
  const pages = [{ id: 'abcdef012345', title: '시험 페이지', summary: '설명' }, { id: 'abcdef012346', title: '둘째' }];
  const list = await Core.encryptEnvelope(key, target, { pages });
  assert.deepEqual(await Core.decryptIndexList(key, list), [pages[0], { ...pages[1], summary: '' }]);
  assert.deepEqual(Object.keys(Core.readIndexFile({ v: 1, lists: { me: list } })), ['me']);
  throwsWith(() => Core.readIndexFile({ v: 2, lists: {} }), 'format');
  throwsWith(() => Core.readIndexFile({ v: 1 }), 'damaged');
  // 목록의 자리(범위 이름)와 봉투의 범위가 다르면 거절한다.
  throwsWith(() => Core.readIndexFile({ v: 1, lists: { family: list } }), 'damaged');

  for (const bad of [{ pages: 'x' }, { pages: [{ id: 'short', title: 't' }] }, { pages: [{ id: 'abcdef012345' }] }, { pages: [{ id: 'abcdef012345', title: 't', summary: 3 }] }]) {
    await rejectsWith(Core.decryptIndexList(key, await Core.encryptEnvelope(key, target, bad)), 'damaged');
  }
  const notPage = await Core.encryptEnvelope(key, { scope: 'me', kid: 1, name: Core.bundleName('abcdef012345') }, { type: 'json', value: 1 });
  await rejectsWith(Core.decryptPage(key, notPage, 'abcdef012345'), 'damaged');
  throwsWith(() => Core.bundleName('../../x'), 'args');
  throwsWith(() => Core.bundleName('SHOUT123'), 'args');
});

test('WebCrypto가 없으면 unsupported다', async () => {
  const vm = await import('node:vm');
  const context = vm.createContext({ TextEncoder, TextDecoder, Uint8Array, atob, btoa });
  context.globalThis = context;
  vm.runInContext(readFileSync(new URL('../vault/vault-core.js', import.meta.url), 'utf8'), context);
  assert.throws(() => context.VaultCore.randomBytes(4), (error) => error.code === 'unsupported');
  await assert.rejects(context.VaultCore.openSlot('x', { id: 'a', kdf: 'PBKDF2-SHA256', iterations: 100000, salt: 'AAAAAAAAAAAAAAAAAAAAAA==', keys: { me: { kid: 1, iv: 'AAAAAAAAAAAAAAAA', data: 'A'.repeat(64) } } }), (error) => error.code === 'unsupported');
});

test('오류 메시지에 코드나 키가 들어가지 않는다', async () => {
  const slot = await Core.createSlot('code-for-test-only', 'owner', { me: { kid: 1, key: rawKey() } }, FAST);
  const error = await Core.openSlot('secret-guess-123', slot).catch((e) => e);
  assert.equal(error.code, 'code');
  assert.equal(error.message, 'wrong code');
  assert.ok(!JSON.stringify({ ...error, message: error.message, stack: error.stack }).includes('secret-guess-123'));
});

// 봉인 도구(scripts/vault_seal.mjs)로 한 번 만들어 둔 금고. 형식이 바뀌어 예전 파일을 못 열게 되면 여기서 걸린다.
// 브라우저 테스트(tests/test_vault_browser.py)도 같은 파일을 연다.
test('고정 픽스처: 도구가 만든 금고를 코드로 연다', async () => {
  const fixture = readJson('fixture.json');
  const keys = readJson('site/vault/keys.json');
  const index = readJson('site/vault/index.enc.json');
  const lists = Core.readIndexFile(index);

  const owner = await Core.openKeys(fixture.codes.owner, keys, { extractable: true });
  assert.deepEqual(Object.keys(owner.keys).sort(), ['family', 'me']);
  for (const scope of ['me', 'family']) {
    assert.equal(owner.keys[scope].kid, fixture.scopes[scope].kid);
    assert.equal(Core.toBase64(new Uint8Array(await crypto.subtle.exportKey('raw', owner.keys[scope].key))), fixture.scopes[scope].key);
  }
  const guest = await Core.openKeys(fixture.codes.family, keys);
  assert.deepEqual(Object.keys(guest.keys), ['family']);
  await rejectsWith(Core.openKeys('not-the-fixture-code', keys), 'code');

  for (const page of fixture.pages) {
    const listed = await Core.decryptIndexList(owner.keys[page.scope].key, lists[page.scope]);
    assert.deepEqual(listed.find((entry) => entry.id === page.id), { id: page.id, title: page.title, summary: page.summary });
    const envelope = readJson(`site/vault/b/${page.id}.enc.json`);
    assert.equal(envelope.scope, page.scope);
    const html = await Core.decryptPage(owner.keys[page.scope].key, envelope, page.id);
    assert.ok(html.includes(page.marker), page.id);
  }
  const data = await Core.decryptEnvelope(owner.keys.me.key, readJson(`site/${fixture.data.name}`), fixture.data.name);
  assert.deepEqual(data, fixture.data.payload);
});

// 실제 금고(vault/)는 키 없이 볼 수 있는 것만 본다: 정해진 파일만 있고, 지금 형식으로 읽힌다.
// 키 파일이나 평문을 실수로 vault/에 넣은 커밋, 형식이 맞지 않는 파일을 넣은 커밋이 여기서 걸린다.
test('실제 금고에는 정해진 파일만 있고 지금 형식으로 읽힌다', () => {
  const dir = new URL('../vault/', import.meta.url);
  const code = ['README.md', 'index.html', 'page.js', 'vault-core.js', 'vault.css', 'vault.js'];
  const data = ['b', 'index.enc.json', 'keys.json'];
  const names = readdirSync(dir).filter((name) => name !== '.DS_Store').sort();
  assert.deepEqual(names.filter((name) => !data.includes(name)), code);

  const scopes = new Set();
  if (names.includes('keys.json')) {
    const slots = Core.readKeysFile(JSON.parse(readFileSync(new URL('keys.json', dir), 'utf8')));
    assert.equal(new Set(slots.map((slot) => slot.id)).size, slots.length);
    for (const slot of slots) for (const key of slot.keys) scopes.add(key.scope);
  }
  if (names.includes('index.enc.json')) {
    const lists = Core.readIndexFile(JSON.parse(readFileSync(new URL('index.enc.json', dir), 'utf8')));
    for (const scope of Object.keys(lists)) assert.ok(scopes.has(scope), 'a list no code can open');
  }
  for (const name of names.includes('b') ? readdirSync(new URL('b/', dir)) : []) {
    assert.match(name, /^[a-z0-9]{8,64}\.enc\.json$/);
    const envelope = Core.readEnvelope(JSON.parse(readFileSync(new URL(`b/${name}`, dir), 'utf8')));
    assert.ok(scopes.has(envelope.scope), 'a bundle no code can open');
    assert.equal((envelope.data.length - 16) % Core.PAD_PAGE, 0);
  }
});

test('잠금 화면이 부르는 파일의 버전 표시가 서로 같다', () => {
  const html = readFileSync(new URL('../vault/index.html', import.meta.url), 'utf8');
  const versions = [...html.matchAll(/(?:vault-core\.js|vault\.js|page\.js|vault\.css)\?v=([0-9a-z]+)/g)].map((m) => m[1]);
  assert.equal(versions.length, 4);
  assert.equal(new Set(versions).size, 1);
});
