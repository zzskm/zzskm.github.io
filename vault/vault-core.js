/* 잠금 공용 모듈의 형식과 암호. 브라우저(전역 VaultCore)와 Node(require)가 같은 파일을 쓴다. 의존하는 것은 WebCrypto뿐이다.

   저장소와 Pages는 공개다. 공개되는 것은 암호문과 열쇠 칸뿐이고, 보호는 코드의 강도가 전부다(README).

   범위 키   범위(me, family …)마다 하나인 무작위 256비트 키. 사람이 입력하지 않는다.
   봉투 v2   {"v":2,"alg":"A256GCM","scope","kid","iv","data"}. 평문은 JSON 객체를 공백으로 블록 배수까지 채운 것.
             인증 데이터(AAD)에 범위·키 번호·파일의 사이트 경로가 들어가서, 다른 자리로 옮긴 파일은 풀리지 않는다.
   열쇠 칸   코드 하나마다 한 칸. 코드 → PBKDF2-SHA256 → 그 칸이 여는 범위 키들을 감싼 것을 푼다.

   오류는 VaultError 하나이고 code로 구분한다. 메시지에 키나 코드, 내용을 넣지 않는다. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VaultCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const ENVELOPE_VERSION = 2;
  const ALG = 'A256GCM';
  const KEYS_VERSION = 1;
  const INDEX_VERSION = 1;
  const KDF_NAME = 'PBKDF2-SHA256';
  // 브라우저에서 1초 안쪽으로 풀리고, 대입은 시도마다 그만큼 느리게 하는 값(garmin-weight의 비공개 기록과 같다).
  const KDF_ITERATIONS = 600000;
  const MIN_ITERATIONS = 100000;
  // 파일이 정하는 값이라 위쪽도 막는다. 고쳐 쓴 파일이 브라우저를 몇 분씩 붙잡지 못하게 한다.
  const MAX_ITERATIONS = 5000000;
  const MAX_SLOTS = 16;
  const KEY_BYTES = 32;
  const IV_BYTES = 12;
  const SALT_BYTES = 16;
  const TAG_BYTES = 16;
  // 평문을 채우는 단위. 작은 차이가 파일 크기로 드러나지 않게 한다. 페이지 묶음은 더 큰 단위를 쓴다.
  const PAD_DATA = 512;
  const PAD_PAGE = 8192;

  const SCOPE_RE = /^[a-z0-9-]{1,32}$/;
  const SLOT_RE = /^[a-z0-9-]{1,32}$/;
  const ID_RE = /^[a-z0-9]{8,64}$/;
  // 봉투가 묶이는 이름: 사이트 루트에서 본 파일 경로(예: vault/b/<id>.enc.json).
  const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
  const INDEX_NAME = 'vault/index.enc.json';

  const EXPIRES_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

  const MESSAGES = {
    code: 'wrong code',
    expired: 'code has expired',
    damaged: 'damaged file',
    format: 'unknown format',
    unsupported: 'crypto unavailable',
    locked: 'scope is locked',
    stale: 'scope key was replaced',
    args: 'bad argument',
    // 아래 셋은 파일을 받아 오는 쪽(vault.js)이 쓴다.
    network: 'request failed',
    missing: 'file not found',
    empty: 'vault is empty',
  };

  class VaultError extends Error {
    constructor(code) {
      super(MESSAGES[code] || 'vault error');
      this.name = 'VaultError';
      this.code = MESSAGES[code] ? code : 'damaged';
    }
  }

  function subtle() {
    const found = root.crypto && root.crypto.subtle;
    if (!found || typeof root.crypto.getRandomValues !== 'function') throw new VaultError('unsupported');
    return found;
  }

  function randomBytes(length) {
    subtle();
    return root.crypto.getRandomValues(new Uint8Array(length));
  }

  function randomId(bytes = 12) {
    return Array.from(randomBytes(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  const utf8 = (text) => new TextEncoder().encode(text);

  const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

  function toBase64(bytes) {
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }

  // 형식이 조금이라도 다르면 거절한다(atob은 공백과 빠진 채움 문자를 받아 준다).
  function fromBase64(text, length) {
    if (typeof text !== 'string' || !B64_RE.test(text)) throw new VaultError('damaged');
    const binary = atob(text);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    if (length !== undefined && out.length !== length) throw new VaultError('damaged');
    return out;
  }

  // 입력한 코드는 양쪽(봉인 도구와 브라우저)에서 같은 방식으로 다듬는다: 유니코드 NFC, 앞뒤 공백 제거.
  function normalizeCode(code) {
    if (typeof code !== 'string') throw new VaultError('args');
    const text = code.normalize('NFC').trim();
    if (!text) throw new VaultError('args');
    return text;
  }

  const isKid = (value) => Number.isSafeInteger(value) && value >= 1;
  const isRev = (value) => Number.isSafeInteger(value) && value >= 1;

  function parseExpires(value, errorCode) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || !EXPIRES_RE.test(value)) throw new VaultError(errorCode);
    const ms = Date.parse(value);
    if (!Number.isFinite(ms) || new Date(ms).toISOString().replace('.000Z', 'Z') !== value) throw new VaultError(errorCode);
    return { iso: value, ms };
  }

  function checkName(name) {
    if (typeof name !== 'string' || !NAME_RE.test(name)) throw new VaultError('args');
    if (name.split('/').some((part) => part === '' || part === '.' || part === '..')) throw new VaultError('args');
    return name;
  }

  function checkId(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new VaultError('args');
    return id;
  }

  const bundleName = (id) => `vault/b/${checkId(id)}.enc.json`;

  // 이름이 맨 뒤라서(범위와 칸 이름에는 '/'가 없다) 서로 다른 조합이 같은 문자열이 되지 않는다.
  const envelopeAad = (scope, kid, name) => utf8(`zzskm-vault/v${ENVELOPE_VERSION}/${ALG}/${scope}/${kid}/${name}`);
  // 만료 시각이 있으면 인증 데이터에 묶어 공개 파일에서 기한만 고쳐 쓰는 것을 막는다.
  const slotAad = (slotId, scope, kid, expires) => utf8(
    expires
      ? `zzskm-vault/slot/v${KEYS_VERSION}/${slotId}/${scope}/${kid}/${expires}`
      : `zzskm-vault/slot/v${KEYS_VERSION}/${slotId}/${scope}/${kid}`,
  );

  function padJson(value, block) {
    if (!Number.isInteger(block) || block < 1 || block > 1048576) throw new VaultError('args');
    const text = utf8(JSON.stringify(value));
    const out = new Uint8Array(Math.max(1, Math.ceil(text.length / block)) * block).fill(0x20);
    out.set(text);
    return out;
  }

  async function importScopeKey(raw, options = {}) {
    if (!(raw instanceof Uint8Array) || raw.length !== KEY_BYTES) throw new VaultError('args');
    return subtle().importKey('raw', raw, { name: 'AES-GCM' }, options.extractable === true, options.usages || ['decrypt']);
  }

  /* 봉투 */

  // IV는 항상 여기서 새로 뽑는다. 호출하는 쪽이 정할 수 없으므로 같은 키로 IV를 다시 쓰는 일이 없다.
  async function encryptEnvelope(key, target, payload, options = {}) {
    const scope = target && target.scope;
    const kid = target && target.kid;
    if (typeof scope !== 'string' || !SCOPE_RE.test(scope) || !isKid(kid)) throw new VaultError('args');
    const name = checkName(target.name);
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw new VaultError('args');
    const iv = randomBytes(IV_BYTES);
    const data = await subtle().encrypt(
      { name: 'AES-GCM', iv, additionalData: envelopeAad(scope, kid, name) },
      key, padJson(payload, options.block === undefined ? PAD_DATA : options.block),
    );
    return { v: ENVELOPE_VERSION, alg: ALG, scope, kid, iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
  }

  // 모양만 본다. 풀기 전에 어느 범위의 것인지 알아야 하는 쪽(브라우저)이 쓴다.
  function readEnvelope(envelope) {
    if (envelope === null || typeof envelope !== 'object' || Array.isArray(envelope)) throw new VaultError('damaged');
    if (envelope.v !== ENVELOPE_VERSION || envelope.alg !== ALG) throw new VaultError('format');
    if (typeof envelope.scope !== 'string' || !SCOPE_RE.test(envelope.scope) || !isKid(envelope.kid)) throw new VaultError('damaged');
    const data = fromBase64(envelope.data);
    if (data.length <= TAG_BYTES) throw new VaultError('damaged');
    return { scope: envelope.scope, kid: envelope.kid, iv: fromBase64(envelope.iv, IV_BYTES), data };
  }

  async function decryptEnvelope(key, envelope, name) {
    const read = readEnvelope(envelope);
    checkName(name);
    let plain;
    try {
      plain = await subtle().decrypt(
        { name: 'AES-GCM', iv: read.iv, additionalData: envelopeAad(read.scope, read.kid, name) }, key, read.data,
      );
    } catch (error) {
      if (error instanceof VaultError) throw error;
      // 다른 키, 고쳐 쓴 암호문, 다른 자리로 옮긴 파일이 모두 여기로 온다.
      throw new VaultError('damaged');
    }
    let payload;
    try {
      payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain));
    } catch {
      throw new VaultError('damaged');
    }
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw new VaultError('damaged');
    return payload;
  }

  /* 열쇠 칸 */

  async function deriveSlotKey(code, salt, iterations) {
    const base = await subtle().importKey('raw', utf8(normalizeCode(code)), 'PBKDF2', false, ['deriveKey']);
    return subtle().deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
      base, { name: 'AES-GCM', length: KEY_BYTES * 8 }, false, ['encrypt', 'unwrapKey'],
    );
  }

  function checkIterations(iterations, errorCode) {
    if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) throw new VaultError(errorCode);
    return iterations;
  }

  // scopeKeys: { 범위: { kid, key: Uint8Array(32) } }. 봉인 도구만 쓴다.
  async function createSlot(code, slotId, scopeKeys, options = {}) {
    if (typeof slotId !== 'string' || !SLOT_RE.test(slotId)) throw new VaultError('args');
    const iterations = checkIterations(options.iterations === undefined ? KDF_ITERATIONS : options.iterations, 'args');
    const expires = parseExpires(options.expires, 'args');
    const scopes = Object.keys(scopeKeys || {}).sort();
    if (!scopes.length) throw new VaultError('args');
    for (const scope of scopes) {
      const entry = scopeKeys[scope];
      if (!SCOPE_RE.test(scope) || !entry || !isKid(entry.kid)) throw new VaultError('args');
      if (!(entry.key instanceof Uint8Array) || entry.key.length !== KEY_BYTES) throw new VaultError('args');
    }
    const salt = randomBytes(SALT_BYTES);
    const kek = await deriveSlotKey(code, salt, iterations);
    const keys = {};
    for (const scope of scopes) {
      const { kid, key } = scopeKeys[scope];
      const iv = randomBytes(IV_BYTES);
      const data = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: slotAad(slotId, scope, kid, expires ? expires.iso : null) }, kek, key);
      keys[scope] = { kid, iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
    }
    const slot = { id: slotId, kdf: KDF_NAME, iterations, salt: toBase64(salt) };
    if (expires) slot.expires = expires.iso;
    slot.keys = keys;
    return slot;
  }

  function readSlot(slot) {
    if (slot === null || typeof slot !== 'object' || Array.isArray(slot)) throw new VaultError('damaged');
    if (slot.kdf !== KDF_NAME) throw new VaultError('format');
    const iterations = checkIterations(slot.iterations, 'format');
    if (typeof slot.id !== 'string' || !SLOT_RE.test(slot.id)) throw new VaultError('damaged');
    const salt = fromBase64(slot.salt);
    if (salt.length < SALT_BYTES || salt.length > 64) throw new VaultError('damaged');
    const expires = parseExpires(slot.expires, 'damaged');
    if (slot.keys === null || typeof slot.keys !== 'object' || Array.isArray(slot.keys)) throw new VaultError('damaged');
    const keys = Object.keys(slot.keys).sort().map((scope) => {
      const entry = slot.keys[scope];
      if (!SCOPE_RE.test(scope) || entry === null || typeof entry !== 'object' || !isKid(entry.kid)) throw new VaultError('damaged');
      return { scope, kid: entry.kid, iv: fromBase64(entry.iv, IV_BYTES), data: fromBase64(entry.data, KEY_BYTES + TAG_BYTES) };
    });
    if (!keys.length) throw new VaultError('damaged');
    return { id: slot.id, iterations, salt, saltText: slot.salt, expires: expires ? expires.iso : null, expiresAt: expires ? expires.ms : null, keys };
  }

  // { 범위: { kid, key: CryptoKey } }. 브라우저에서는 꺼낼 수 없는 키로 바로 풀려서, 범위 키의 바이트가 스크립트에 나오지 않는다.
  async function openSlot(code, slot, options = {}) {
    const read = readSlot(slot);
    const now = options.now === undefined ? Date.now() : options.now;
    const kek = await deriveSlotKey(code, read.salt, read.iterations);
    const out = {};
    for (let i = 0; i < read.keys.length; i += 1) {
      const { scope, kid, iv, data } = read.keys[i];
      try {
        out[scope] = {
          kid,
          key: await subtle().unwrapKey(
            'raw', data, kek, { name: 'AES-GCM', iv, additionalData: slotAad(read.id, scope, kid, read.expires) },
            { name: 'AES-GCM' }, options.extractable === true, options.usages || ['decrypt'],
          ),
        };
      } catch {
        // 첫 키가 안 풀리면 코드가 다른 것이다. 첫 키는 풀렸는데 뒤의 것이 안 풀리면 칸이 상한 것이다.
        throw new VaultError(i === 0 ? 'code' : 'damaged');
      }
    }
    if (read.expiresAt !== null && read.expiresAt <= now && options.ignoreExpiry !== true) throw new VaultError('expired');
    return out;
  }

  function readKeysRev(file) {
    if (file === null || typeof file !== 'object' || Array.isArray(file)) throw new VaultError('damaged');
    if (file.v !== KEYS_VERSION) throw new VaultError('format');
    if (file.rev === undefined) return 1;
    if (!isRev(file.rev)) throw new VaultError('damaged');
    return file.rev;
  }

  function readKeysFile(file) {
    readKeysRev(file);
    // 틀린 코드는 모든 칸에서 키 유도를 한 번씩 한다. 칸 수도 막아서 고쳐 쓴 파일이 브라우저를 붙잡지 못하게 한다.
    if (!Array.isArray(file.slots) || file.slots.length > MAX_SLOTS) throw new VaultError('damaged');
    return file.slots.map(readSlot);
  }

  // 칸을 앞에서부터 시도해 처음 열리는 칸의 키를 돌려준다: { slot, salt, rev, expires, expiresAt, keys }.
  // 어느 칸도 안 열리면 'code', 맞는 칸이 만료됐으면 'expired'.
  async function openKeys(code, file, options = {}) {
    const rev = readKeysRev(file);
    const parsed = readKeysFile(file); // 키 유도에 시간을 쓰기 전에 모든 칸의 모양을 본다
    normalizeCode(code);
    let sawExpired = false;
    for (let i = 0; i < file.slots.length; i += 1) {
      const slot = file.slots[i];
      const info = parsed[i];
      try {
        const keys = await openSlot(code, slot, options);
        return { slot: slot.id, salt: slot.salt, rev, expires: info.expires, expiresAt: info.expiresAt, keys };
      } catch (error) {
        if (error instanceof VaultError && error.code === 'expired') {
          sawExpired = true;
          continue;
        }
        if (!(error instanceof VaultError) || error.code !== 'code') throw error;
      }
    }
    throw new VaultError(sawExpired ? 'expired' : 'code');
  }

  /* 잠긴 페이지의 목록과 묶음 */

  function readIndexFile(file) {
    if (file === null || typeof file !== 'object' || Array.isArray(file)) throw new VaultError('damaged');
    if (file.v !== INDEX_VERSION) throw new VaultError('format');
    if (file.lists === null || typeof file.lists !== 'object' || Array.isArray(file.lists)) throw new VaultError('damaged');
    for (const scope of Object.keys(file.lists)) {
      if (!SCOPE_RE.test(scope) || readEnvelope(file.lists[scope]).scope !== scope) throw new VaultError('damaged');
    }
    return file.lists;
  }

  function checkPages(pages) {
    if (!Array.isArray(pages)) throw new VaultError('damaged');
    return pages.map((page) => {
      if (page === null || typeof page !== 'object' || typeof page.id !== 'string' || !ID_RE.test(page.id)) throw new VaultError('damaged');
      if (typeof page.title !== 'string' || !page.title) throw new VaultError('damaged');
      if (page.summary !== undefined && typeof page.summary !== 'string') throw new VaultError('damaged');
      return { id: page.id, title: page.title, summary: page.summary || '' };
    });
  }

  async function decryptIndexList(key, envelope) {
    return checkPages((await decryptEnvelope(key, envelope, INDEX_NAME)).pages);
  }

  async function decryptPage(key, envelope, id) {
    const payload = await decryptEnvelope(key, envelope, bundleName(id));
    if (payload.type !== 'page' || typeof payload.html !== 'string') throw new VaultError('damaged');
    return payload.html;
  }

  return {
    ENVELOPE_VERSION, ALG, KEYS_VERSION, INDEX_VERSION, KDF_NAME, KDF_ITERATIONS, MIN_ITERATIONS, MAX_ITERATIONS, MAX_SLOTS,
    KEY_BYTES, PAD_DATA, PAD_PAGE, SCOPE_RE, SLOT_RE, ID_RE, INDEX_NAME,
    VaultError, randomBytes, randomId, toBase64, fromBase64, normalizeCode, checkName, bundleName,
    importScopeKey, encryptEnvelope, readEnvelope, decryptEnvelope,
    createSlot, readSlot, openSlot, readKeysRev, readKeysFile, openKeys,
    readIndexFile, checkPages, decryptIndexList, decryptPage,
  };
});
