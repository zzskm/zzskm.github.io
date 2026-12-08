/* 잠금 공용 모듈의 브라우저 쪽. vault-core.js 다음에 불러온다(전역 Vault).

   하는 일: 코드 입력 칸, 공유 주소(#k=…) 자동 열기, 코드로 범위 키 풀기, 푼 키 보관, 봉투 풀기.
   - 입력한 코드와 주소의 코드는 어디에도 저장하지 않는다. 입력 칸은 읽자마자 비우고 주소의 #k=도 바로 지운다.
   - 범위 키는 꺼낼 수 없는(extractable: false) 복호화 전용 CryptoKey로만 가진다. 키의 바이트는 스크립트에 나오지 않는다.
   - "이 기기에 기억"을 켜면 IndexedDB에 둔다(칸에 만료일이 있으면 그때까지). 끄면 이 탭의 것으로 12시간 둔다.
   - 공유 주소(#k=…)로 열면 이 기기에 12시간(칸의 만료일이 더 이르면 그때까지) 저장해, 다음 방문 때 코드 없이 열린다.
   - 보관된 키가 있으면 keys.json의 판번호(rev)·칸·만료일을 확인해, 관리자가 키를 삭제·회수했으면 저장된 키를 모두 지운다.
   - "잠그기"는 이 출처에 보관된 키를 모두 지운다. 열려 있는 다른 탭도 같이 잠긴다.
   같은 출처의 다른 스크립트는 보관된 키를 쓸 수 있다(꺼낼 수는 없다). 한계는 README에 있다. */
(function (root) {
  'use strict';

  const Core = root.VaultCore;
  if (!Core) throw new Error('vault-core.js must be loaded before vault.js');
  const { VaultError } = Core;

  const DB_NAME = 'zzskm-vault';
  const DB_VERSION = 1;
  const STORE = 'keys';
  const TAB_KEY = 'vault.tab';
  const TAB_RE = /^[0-9a-f]{24}$/;
  const TAB_TTL_MS = 12 * 60 * 60 * 1000;
  const LINK_TTL_MS = 12 * 60 * 60 * 1000;
  const CHANNEL_NAME = 'zzskm-vault';
  const DEVICE = 'device';
  const MEMORY = 'memory';

  // 이 파일의 주소에서 금고 폴더와 사이트 루트를 정한다. 어느 깊이의 페이지가 불러도 같은 곳을 본다.
  const script = root.document.currentScript;
  const vaultBase = new URL('.', script && script.src ? script.src : new URL('/vault/vault.js', root.location.href));
  const siteRoot = new URL('../', vaultBase);

  const MESSAGES = {
    code: '코드가 맞지 않습니다.',
    expired: '만료된 코드입니다.',
    empty: '아직 잠긴 페이지가 없습니다.',
    network: '불러오지 못했습니다. 연결을 확인하고 다시 시도해 주세요.',
    missing: '페이지를 찾을 수 없습니다.',
    damaged: '파일이 손상되어 열 수 없습니다.',
    format: '이 화면이 모르는 형식입니다. 새로 고친 뒤 다시 시도해 주세요.',
    unsupported: '이 브라우저에서는 열 수 없습니다. 보안 연결(https)과 최신 브라우저가 필요합니다.',
    locked: '코드를 넣어 주세요.',
    stale: '잠금이 바뀌었습니다. 코드를 다시 넣어 주세요.',
    args: '주소가 올바르지 않습니다.',
  };
  const message = (error) => (error instanceof VaultError && MESSAGES[error.code]) || '열 수 없습니다.';

  // 다른 사이트가 이 화면을 틀 안에 넣었을 때는 주소의 코드를 쓰지 않는다.
  function framedByOther() {
    if (root.top === root.self) return false;
    try {
      return root.top.location.origin !== root.location.origin;
    } catch {
      return true;
    }
  }

  // 공유 주소(#k=<코드>): 읽자마자 주소창에서 지운다. 서버로 가지 않고 새로 고침·페이지 스크립트에도 남지 않게 한다.
  function takeHashCode() {
    const match = /^#k=([^&#]+)$/.exec(root.location.hash || '');
    if (!match) return null;
    try {
      root.history.replaceState(root.history.state, '', root.location.pathname + root.location.search);
    } catch {
      // 주소를 고치지 못해도 여는 것은 계속한다
    }
    if (framedByOther()) return null;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return null;
    }
  }

  // 지금 열려 있는 범위: 범위 → { kid, rev, slot, salt, key, holder, expires }.
  const held = new Map();
  const staleScopes = new Set();
  const expiredScopes = new Set();
  const lockListeners = new Set();
  let storage = true; // IndexedDB를 쓸 수 있는가. 못 쓰면 키는 이 문서의 메모리에만 있다.
  let dbPromise = null;
  let verified = false; // 이번 화면에서 keys.json과 대조했는가
  let lastNotice = null; // 'stale' | 'expired' | null
  let pendingLinkCode = takeHashCode();
  let linkError = null;
  let linkUnlocked = false;

  /* 보관 */

  function openDb() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const request = root.indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' });
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => {
            db.close();
            dbPromise = null;
          };
          resolve(db);
        };
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('blocked'));
      });
      dbPromise.catch(() => {
        dbPromise = null;
      });
    }
    return dbPromise;
  }

  // run(store)가 돌려준 요청의 결과를, 트랜잭션이 끝난 뒤에 준다.
  async function withStore(mode, run) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request ? request.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  // 탭마다 다른 표시. 탭을 닫으면 사라지므로, 기억하지 않은 키는 다른 탭에서 쓰이지 않는다. 비밀 값은 아니다.
  function tabToken(create) {
    try {
      let token = root.sessionStorage.getItem(TAB_KEY);
      if (token !== null && !TAB_RE.test(token)) token = null;
      if (!token && create) {
        token = Core.randomId(12);
        root.sessionStorage.setItem(TAB_KEY, token);
      }
      return token;
    } catch {
      return null; // sessionStorage를 못 쓰면 기억하지 않은 키는 메모리에만 둔다
    }
  }

  function usable(record) {
    return record !== null && typeof record === 'object' && typeof record.id === 'string' && typeof record.holder === 'string'
      && typeof record.scope === 'string' && Core.SCOPE_RE.test(record.scope)
      && Number.isSafeInteger(record.kid) && record.kid >= 1
      && Number.isSafeInteger(record.rev) && record.rev >= 1
      && typeof record.slot === 'string' && Core.SLOT_RE.test(record.slot)
      && typeof record.salt === 'string' && record.salt.length > 0
      && (record.expires === null || Number.isFinite(record.expires))
      // 꺼낼 수 있는 키나 다른 용도의 키는 이 모듈이 넣은 것이 아니다. 쓰지 않고 지운다.
      && record.key instanceof root.CryptoKey && record.key.extractable === false
      && record.key.usages.length === 1 && record.key.usages[0] === 'decrypt';
  }

  async function loadStored() {
    let records;
    try {
      records = await withStore('readonly', (store) => store.getAll());
    } catch {
      storage = false;
      return;
    }
    storage = true;
    const now = Date.now();
    const token = tabToken(false);
    const mine = token ? `tab:${token}` : null;
    const next = new Map();
    const dead = [];
    for (const record of records) {
      if (!usable(record) || (record.expires !== null && record.expires <= now)) {
        if (record && record.id !== undefined) dead.push(record.id);
      } else if (record.holder === mine || (record.holder === DEVICE && !next.has(record.scope))) {
        // 이 탭에서 연 키가 기기에 기억된 키보다 먼저다.
        next.set(record.scope, {
          kid: record.kid, rev: record.rev, slot: record.slot, salt: record.salt,
          key: record.key, holder: record.holder, expires: record.expires,
        });
      }
    }
    for (const [scope, entry] of held) if (entry.holder === MEMORY && !next.has(scope)) next.set(scope, entry);
    held.clear();
    for (const [scope, entry] of next) held.set(scope, entry);
    if (dead.length) {
      withStore('readwrite', (store) => {
        for (const id of dead) store.delete(id);
      }).catch(() => {});
    }
  }

  function forget(scope) {
    const entry = held.get(scope);
    held.delete(scope);
    if (!entry || entry.holder === MEMORY) return;
    withStore('readwrite', (store) => {
      store.delete(`${entry.holder}:${scope}`);
    }).catch(() => {});
  }

  async function clearAllStale(options = {}) {
    for (const scope of held.keys()) staleScopes.add(scope);
    if (held.size) lastNotice = 'stale';
    held.clear();
    try {
      root.sessionStorage.removeItem(TAB_KEY);
    } catch {
      // 없으면 지울 것도 없다
    }
    if (storage) {
      try {
        await withStore('readwrite', (store) => {
          store.clear();
        });
      } catch {
        // 보관소 정리 실패는 무시한다
      }
    }
    announce('lock', options);
  }

  // 보관된 키가 현재 keys.json의 판번호(rev)·칸·만료일과 맞는지 확인한다.
  // 관리자가 키를 삭제·회수해 rev가 올라갔으면 이 기기에 저장된 예전 판번호의 키를 모두 지운다.
  async function syncWithKeysFile(file, options = {}) {
    const rev = Core.readKeysRev(file);
    const parsed = Core.readKeysFile(file);
    const bySlot = new Map(parsed.map((slot) => [slot.id, slot]));
    const now = Date.now();
    let revMismatch = false;
    const dropIds = [];
    const tighten = [];

    for (const [scope, entry] of [...held.entries()]) {
      if (entry.rev !== rev) {
        revMismatch = true;
        held.delete(scope);
        staleScopes.add(scope);
        lastNotice = 'stale';
        if (entry.holder !== MEMORY) dropIds.push(`${entry.holder}:${scope}`);
        continue;
      }
      const slot = bySlot.get(entry.slot);
      const slotKey = slot && slot.keys.find((item) => item.scope === scope);
      if (!slot || slot.saltText !== entry.salt || !slotKey || slotKey.kid !== entry.kid) {
        held.delete(scope);
        staleScopes.add(scope);
        lastNotice = 'stale';
        if (entry.holder !== MEMORY) dropIds.push(`${entry.holder}:${scope}`);
        continue;
      }
      if ((slot.expiresAt !== null && slot.expiresAt <= now) || (entry.expires !== null && entry.expires <= now)) {
        held.delete(scope);
        expiredScopes.add(scope);
        if (!lastNotice) lastNotice = 'expired';
        if (entry.holder !== MEMORY) dropIds.push(`${entry.holder}:${scope}`);
        continue;
      }
      if (slot.expiresAt !== null && (entry.expires === null || slot.expiresAt < entry.expires)) {
        entry.expires = slot.expiresAt;
        if (entry.holder !== MEMORY) {
          tighten.push({
            id: `${entry.holder}:${scope}`, holder: entry.holder, scope,
            kid: entry.kid, rev: entry.rev, slot: entry.slot, salt: entry.salt,
            key: entry.key, expires: entry.expires,
          });
        }
      }
    }

    if (revMismatch && storage) {
      try {
        const all = await withStore('readonly', (store) => store.getAll());
        const oldIds = all.filter((rec) => !rec || rec.rev !== rev).map((rec) => rec && rec.id).filter((id) => id !== undefined);
        if (oldIds.length) {
          await withStore('readwrite', (store) => {
            for (const id of oldIds) store.delete(id);
          });
        }
      } catch {
        // 무시
      }
      if (!held.size) announce('lock', options);
      else announce('change', options);
      return;
    }

    if ((dropIds.length || tighten.length) && storage) {
      try {
        await withStore('readwrite', (store) => {
          for (const id of dropIds) store.delete(id);
          for (const rec of tighten) store.put(rec);
        });
      } catch {
        // 무시
      }
    }
    if (dropIds.length) {
      if (!held.size) announce('lock', options);
      else announce('change', options);
    }
  }

  /* 다른 탭과 맞추기 */

  let channel = null;
  try {
    channel = new root.BroadcastChannel(CHANNEL_NAME);
  } catch {
    channel = null; // 없으면 다른 탭은 다음에 열 때 알게 된다
  }

  // 'vault:change' 이벤트의 detail: { type: 'change' | 'lock', local: 이 탭에서 한 일인가 }.
  function notify(type, local) {
    if (type === 'lock') {
      for (const listener of [...lockListeners]) {
        try {
          listener();
        } catch {
          // 한 곳의 오류가 다른 곳을 막지 않게 한다
        }
      }
    }
    root.dispatchEvent(new root.CustomEvent('vault:change', { detail: { type, local } }));
  }

  function announce(type, options = {}) {
    if (channel) {
      try {
        channel.postMessage({ type });
      } catch {
        // 닫힌 채널
      }
    }
    if (!options.remoteOnly) notify(type, true);
  }

  if (channel) {
    channel.onmessage = (event) => {
      const type = event.data && event.data.type;
      if (type === 'lock') {
        held.clear();
        verified = false;
        notify('lock', false);
      } else if (type === 'change') {
        loadStored().then(() => {
          verified = false;
          notify('change', false);
        });
      }
    };
  }

  async function init() {
    await loadStored();
    const needsSync = held.size > 0;
    const code = pendingLinkCode;
    pendingLinkCode = null;
    let file = null;
    if (needsSync || code !== null) {
      try {
        file = await fetchPublic(new URL('keys.json', vaultBase), 'empty');
      } catch (error) {
        if (error instanceof VaultError && error.code === 'empty') {
          if (needsSync) await clearAllStale({ remoteOnly: true });
          if (code !== null) linkError = error;
          verified = true;
          return;
        }
        if (code !== null) linkError = error instanceof VaultError ? error : new VaultError('network');
        return;
      }
    }
    if (needsSync && file) {
      try {
        await syncWithKeysFile(file, { remoteOnly: true });
        verified = true;
      } catch (error) {
        if (code !== null) linkError = error instanceof VaultError ? error : new VaultError('damaged');
      }
    }
    if (code !== null && file) {
      try {
        await unlockWithCode(code, { remember: true, ttlMs: LINK_TTL_MS, keysFile: file, remoteOnly: true });
        linkUnlocked = true;
      } catch (error) {
        linkError = error instanceof VaultError ? error : new VaultError('damaged');
      }
    }
  }

  const readyPromise = init();
  const ready = () => readyPromise;

  async function ensureVerified() {
    if (verified || !held.size) return;
    let file;
    try {
      file = await fetchPublic(new URL('keys.json', vaultBase), 'empty');
    } catch (error) {
      if (error instanceof VaultError && error.code === 'empty') {
        await clearAllStale();
        verified = true;
        return;
      }
      throw error;
    }
    await syncWithKeysFile(file);
    verified = true;
  }

  /* 공개 파일 받기 */

  async function fetchPublic(url, missingCode) {
    let response;
    try {
      // 항상 서버에 다시 물어본다. Pages의 캐시 시간 동안 예전 열쇠 칸이나 예전 묶음이 보이지 않게 한다.
      response = await root.fetch(url, { cache: 'no-cache', credentials: 'omit' });
    } catch {
      throw new VaultError('network');
    }
    if (response.status === 404) throw new VaultError(missingCode || 'missing');
    if (!response.ok) throw new VaultError('network');
    try {
      return await response.json();
    } catch {
      throw new VaultError('damaged');
    }
  }

  // 봉투가 묶인 이름: 사이트 루트에서 본 경로. 주소의 ?v= 같은 질의는 이름에 들어가지 않는다.
  function nameOf(url) {
    if (url.origin !== siteRoot.origin || !url.pathname.startsWith(siteRoot.pathname)) throw new VaultError('args');
    let name;
    try {
      name = decodeURIComponent(url.pathname.slice(siteRoot.pathname.length));
    } catch {
      throw new VaultError('args');
    }
    return Core.checkName(name);
  }

  /* 열기 */

  // 금고가 만들어져 있는가(열쇠 칸 파일이 있는가).
  async function exists() {
    try {
      await fetchPublic(new URL('keys.json', vaultBase), 'empty');
      return true;
    } catch (error) {
      if (error instanceof VaultError && error.code === 'empty') return false;
      throw error;
    }
  }

  async function unlockWithCode(code, options = {}) {
    if (!options.keysFile) await ready();
    const file = options.keysFile || await fetchPublic(new URL('keys.json', vaultBase), 'empty');
    const opened = await Core.openKeys(code, file); // 꺼낼 수 없는 복호화 전용 키로 풀린다
    const scopes = Object.keys(opened.keys).sort();
    const now = Date.now();

    let holder = MEMORY;
    if (storage) {
      const token = options.remember === true ? null : tabToken(true);
      if (options.remember === true) holder = DEVICE;
      else if (token) holder = `tab:${token}`;
    }
    let expires = opened.expiresAt;
    if (holder === DEVICE) {
      if (Number.isFinite(options.ttlMs) && options.ttlMs > 0) {
        const cap = now + options.ttlMs;
        expires = expires === null ? cap : Math.min(expires, cap);
      }
    } else {
      const cap = now + TAB_TTL_MS;
      expires = expires === null ? cap : Math.min(expires, cap);
    }
    if (holder !== MEMORY) {
      try {
        await withStore('readwrite', (store) => {
          for (const scope of scopes) {
            store.put({
              id: `${holder}:${scope}`, holder, scope,
              kid: opened.keys[scope].kid, rev: opened.rev, slot: opened.slot, salt: opened.salt,
              key: opened.keys[scope].key, expires,
            });
          }
        });
      } catch {
        storage = false;
        holder = MEMORY;
      }
    }
    for (const scope of scopes) {
      held.set(scope, {
        kid: opened.keys[scope].kid, rev: opened.rev, slot: opened.slot, salt: opened.salt,
        key: opened.keys[scope].key, holder, expires,
      });
      staleScopes.delete(scope);
      expiredScopes.delete(scope);
    }
    lastNotice = null;
    verified = true;
    announce('change', options);
    return { scopes, remembered: holder === DEVICE, stored: holder !== MEMORY, expires };
  }

  // 이 출처에 보관된 키를 모두 지운다. 보관소를 비우지 못했으면 false.
  async function lock() {
    held.clear();
    staleScopes.clear();
    expiredScopes.clear();
    lastNotice = null;
    verified = false;
    try {
      root.sessionStorage.removeItem(TAB_KEY);
    } catch {
      // 없으면 지울 것도 없다
    }
    let cleared = true;
    try {
      await withStore('readwrite', (store) => {
        store.clear();
      });
    } catch {
      cleared = !storage;
    }
    announce('lock');
    return cleared;
  }

  function onLock(listener) {
    lockListeners.add(listener);
    return () => lockListeners.delete(listener);
  }

  async function keyFor(envelope) {
    await ready();
    await ensureVerified();
    const { scope, kid } = Core.readEnvelope(envelope);
    const entry = held.get(scope);
    if (!entry) {
      if (staleScopes.delete(scope)) throw new VaultError('stale');
      if (expiredScopes.delete(scope)) throw new VaultError('expired');
      throw new VaultError('locked');
    }
    if (entry.expires !== null && entry.expires <= Date.now()) {
      forget(scope);
      throw new VaultError('expired');
    }
    if (entry.kid !== kid) {
      // 범위 키가 바뀌었다. 가진 키는 더 쓸모가 없으니 버리고 코드를 다시 받는다.
      forget(scope);
      throw new VaultError('stale');
    }
    return entry.key;
  }

  function takeLinkError() {
    const error = linkError;
    linkError = null;
    return error;
  }

  function takeLinkUnlocked() {
    const unlocked = linkUnlocked;
    linkUnlocked = false;
    return unlocked;
  }

  function takeNotice() {
    const notice = lastNotice;
    lastNotice = null;
    return notice;
  }

  // name: 그 봉투 파일의 사이트 경로(예: 'garmin-weight/data/private.enc.json').
  async function decryptEnvelope(envelope, name) {
    return Core.decryptEnvelope(await keyFor(envelope), envelope, name);
  }

  // 잠긴 JSON 파일을 받아서 푼다. url은 지금 페이지 기준의 상대 주소여도 된다.
  async function fetchJson(url) {
    const target = new URL(url, root.document.baseURI);
    const name = nameOf(target);
    return decryptEnvelope(await fetchPublic(target), name);
  }

  // 지금 열린 범위의 목록: [{ scope, id, title, summary }].
  async function listPages() {
    await ready();
    await ensureVerified();
    let file;
    try {
      file = await fetchPublic(new URL('index.enc.json', vaultBase));
    } catch (error) {
      if (error instanceof VaultError && error.code === 'missing') return [];
      throw error;
    }
    const lists = Core.readIndexFile(file);
    const pages = [];
    for (const scope of Object.keys(lists).sort()) {
      if (!held.has(scope)) continue;
      let key;
      try {
        key = await keyFor(lists[scope]);
      } catch (error) {
        if (error instanceof VaultError && error.code === 'stale') continue;
        throw error;
      }
      for (const page of await Core.decryptIndexList(key, lists[scope])) pages.push({ scope, ...page });
    }
    return pages;
  }

  async function openPage(id) {
    if (typeof id !== 'string' || !Core.ID_RE.test(id)) throw new VaultError('args');
    const envelope = await fetchPublic(new URL(`b/${id}.enc.json`, vaultBase));
    return Core.decryptPage(await keyFor(envelope), envelope, id);
  }

  /* 코드 입력 칸 */

  let entryCount = 0;

  function element(tag, className, text) {
    const node = root.document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // container 안을 코드 입력 칸으로 바꾼다. 열리면 options.onUnlocked({ scopes, remembered, stored })를 부른다.
  function mountEntry(container, options = {}) {
    entryCount += 1;
    const inputId = `vault-code-${entryCount}`;
    const form = element('form', 'vault-entry');
    form.noValidate = true;

    const label = element('label', 'vault-entry__label', '코드');
    label.htmlFor = inputId;
    const input = element('input', 'vault-entry__input');
    input.id = inputId;
    input.type = 'password';
    // name을 주지 않는다. 스크립트가 멈춰 폼이 그대로 제출되더라도 코드가 주소에 붙지 않는다.
    // 비밀번호 관리자가 긴 코드를 대신 넣을 수 있게 둔다. 이 모듈은 값을 저장하지 않는다.
    input.autocomplete = 'current-password';
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('autocorrect', 'off');
    input.spellcheck = false;
    input.enterKeyHint = 'go';

    const remember = element('label', 'vault-entry__remember');
    const check = element('input');
    check.type = 'checkbox';
    remember.append(check, element('span', '', '이 기기에 기억'));

    const submit = element('button', 'vault-entry__submit', '열기');
    submit.type = 'submit';
    let initialMessage = options.message || '';
    if (!initialMessage && linkError) {
      const error = takeLinkError();
      if (error.code === 'code') initialMessage = '이 주소로는 열 수 없습니다. 코드를 넣어 주세요.';
      else if (error.code === 'expired') initialMessage = '만료된 주소입니다. 코드를 넣어 주세요.';
      else initialMessage = message(error);
    }
    const status = element('p', 'vault-entry__message', initialMessage);
    status.setAttribute('role', 'status');

    form.append(label, input, remember, submit, status);

    const supported = Boolean(root.crypto && root.crypto.subtle);
    if (!supported) {
      status.textContent = MESSAGES.unsupported;
      input.disabled = check.disabled = submit.disabled = true;
    }
    ready().then(() => {
      // 보관소를 못 쓰는 브라우저(일부 사생활 보호 모드)에서는 기억할 수 없다.
      if (!storage) remember.hidden = true;
    });

    let busy = false;
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (busy || !supported) return;
      const code = input.value;
      input.value = ''; // 읽자마자 비운다
      if (!code.trim()) {
        status.textContent = MESSAGES.locked;
        input.focus();
        return;
      }
      busy = true;
      input.disabled = check.disabled = submit.disabled = true;
      status.textContent = '확인하는 중…';
      let result = null;
      try {
        result = await unlockWithCode(code, { remember: check.checked && !remember.hidden });
        status.textContent = '';
      } catch (error) {
        status.textContent = message(error);
      }
      busy = false;
      input.disabled = check.disabled = submit.disabled = false;
      if (result) {
        if (typeof options.onUnlocked === 'function') options.onUnlocked(result);
      } else {
        input.focus();
      }
    });

    container.replaceChildren(form);
    return { form, input, focus: () => input.focus(), setMessage: (text) => { status.textContent = text; } };
  }

  root.Vault = {
    ready,
    exists,
    scopes: () => [...held.keys()].sort(),
    isUnlocked: (scope) => (scope === undefined ? held.size > 0 : held.has(scope)),
    canStore: () => storage,
    unlockWithCode,
    lock,
    onLock,
    decryptEnvelope,
    fetchJson,
    listPages,
    openPage,
    mountEntry,
    message,
    takeLinkError,
    takeLinkUnlocked,
    takeNotice,
    base: vaultBase.href,
  };
})(window);
