#!/usr/bin/env node
// 잠금 공용 모듈의 봉인 도구. 범위 키를 만들고, 코드로 열쇠 칸을 만들고, 페이지를 암호문으로 바꿔 vault/에 넣는다.
// 형식과 암호는 vault/vault-core.js(브라우저와 같은 파일)에 있다. 쓰는 순서는 vault/README.md에 있다.
//
// 지키는 것:
// - 범위 키 파일은 저장소 밖에 있어야 한다(--keys 또는 환경 변수 VAULT_KEYS_FILE). 저장소 안의 경로는 거절한다.
// - 키와 코드는 화면에도 공개 파일에도 쓰지 않는다. 공개 파일(vault/)에는 제목도 시각도 넣지 않는다.
// - 저장소가 추적 중인 평문은 --allow-tracked 없이는 봉인하지 않는다(이미 공개된 것을 잠가도 소용이 없다).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const Core = createRequire(import.meta.url)('../vault/vault-core.js');

const USAGE = `사용법: node scripts/vault_seal.mjs <명령> [옵션]

  init [--scopes me,family,trip]                 범위 키를 만든다(이미 있는 범위는 건드리지 않는다)
  slot add --slot <이름> --scopes me,family [--expires <기한>]
                                                 코드를 받아 열쇠 칸을 만들거나 바꾼다
  slot add --slot <이름> --scopes trip --link [--expires <기한>]
                                                 코드를 묻지 않고 무작위 코드를 만들어 공유 주소를 알려 준다
  link --slot <이름> [--id <id>]                 --link로 만든 칸의 공유 주소를 다시 보여 준다
  slot remove --slot <이름>                      열쇠 칸을 지우고 열쇠 판번호(rev)를 올려 저장된 키를 모두 만료시킨다
  slot revoke                                    열쇠 판번호(rev)를 올려 브라우저에 저장된 모든 키를 만료시킨다
  slot list                                      열쇠 칸과 그 칸이 여는 범위·만료일
  seal --scope <범위> --title <제목> [--summary <설명>] [--id <id>] [--site-path </원래/주소.html>]
       [--allow-tracked] <page.html>             페이지를 파일 하나로 묶어 봉인한다
  data --scope <범위> --out <사이트 경로> <file.json>   JSON 데이터 파일 하나를 봉인한다
  remove --id <id>                               묶음과 목록 항목을 지운다
  rotate --scope <범위>                          범위 키를 새로 만들고 그 범위를 다시 암호화한다(코드가 샜을 때)
  list                                           잠긴 페이지의 범위, id, 제목(이 터미널에만 나온다)
  verify [--with-code] [<데이터 파일의 사이트 경로> ...]
                                                 모든 묶음과 목록이 키 파일로 풀리는지 본다.
                                                 --with-code면 코드를 받아 그 코드로 열리는 칸도 확인한다

공통 옵션
  --keys <파일>      범위 키 파일(저장소 밖). 없으면 환경 변수 VAULT_KEYS_FILE
  --repo <폴더>      사이트 저장소의 루트(기본: 이 스크립트의 위 폴더)
  --code-file <파일> 코드를 파일에서 읽는다. 없으면 환경 변수 VAULT_CODE, 그것도 없으면 터미널에서 묻는다
  --site <주소>      공유 주소의 앞부분(예: https://example.github.io). 없으면 환경 변수 VAULT_SITE,
                     그것도 없으면 origin 원격의 GitHub Pages 주소로 어림한다
  --expires <기한>   열쇠 칸의 만료 시각(예: 2026-12-31, 7d, 12h, 2026-12-31T23:59:59+09:00)
`;

const VALUE_FLAGS = new Set(['keys', 'repo', 'scopes', 'slot', 'scope', 'title', 'summary', 'id', 'site-path', 'code-file', 'iterations', 'out', 'site', 'expires']);
const BOOL_FLAGS = new Set(['allow-tracked', 'with-code', 'help', 'link']);
// 공유 주소에 담는 코드: 무작위 16바이트를 16진수로 적은 것. 사람이 치지 않으므로 길어도 된다.
const LINK_CODE_RE = /^[0-9a-f]{32}$/;
const ASSET_LIMIT = 512 * 1024; // 이보다 큰 그림·글꼴은 묶음에 넣지 않는다
const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
};

class Fail extends Error {}
class Usage extends Error {}

const say = (text) => process.stdout.write(`${text}\n`);
const warn = (text) => process.stderr.write(`경고: ${text}\n`);
const note = (text) => process.stderr.write(`${text}\n`);

function parseArgs(argv) {
  const flags = {};
  const words = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      words.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split(/=(.*)/s);
    if (BOOL_FLAGS.has(name)) {
      flags[name] = true;
    } else if (VALUE_FLAGS.has(name)) {
      const value = inline !== undefined ? inline : argv[i += 1];
      if (value === undefined) throw new Usage(`--${name}에 값이 없습니다.`);
      flags[name] = value;
    } else {
      throw new Usage(`모르는 옵션입니다: --${name}`);
    }
  }
  return { flags, words };
}

/* 경로 */

// 아직 없는 파일이어도, 있는 데까지의 조상 폴더는 실제 경로(심볼릭 링크, 대소문자)로 바꾼다.
function realish(target) {
  let current = path.resolve(target);
  const tail = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    tail.unshift(path.basename(current));
    current = parent;
  }
  try {
    current = fs.realpathSync.native(current);
  } catch {
    // 못 읽으면 적힌 경로로 비교한다.
  }
  return path.join(current, ...tail);
}

function samePath(a, b) {
  let x = realish(a);
  let y = realish(b);
  if (process.platform === 'win32') {
    x = x.toLowerCase();
    y = y.toLowerCase();
  }
  return x === y;
}

function isInside(dir, target) {
  let a = realish(dir);
  let b = realish(target);
  if (process.platform === 'win32') {
    a = a.toLowerCase();
    b = b.toLowerCase();
  }
  const relative = path.relative(a, b);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

const toPosix = (text) => text.split(path.sep).join('/');

function writeAtomic(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temp, text, { encoding: 'utf8', mode });
  fs.renameSync(temp, file);
}

function readJson(file, what) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Fail(`${what}을(를) 읽을 수 없습니다: ${file}`);
  }
}

// 공개 파일은 줄을 나눠 쓴다. 바뀐 칸이나 목록만 diff에 나온다.
const publicJson = (value) => `${JSON.stringify(value, null, 1)}\n`;

function gitTracks(repo, file) {
  if (!isInside(repo, file)) return false;
  const relative = toPosix(path.relative(realish(repo), realish(file)));
  const result = spawnSync('git', ['-C', repo, 'ls-files', '--error-unmatch', '--', relative], { stdio: 'ignore' });
  return result.status === 0;
}

function insideSomeWorkTree(dir) {
  const result = spawnSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return result.status === 0 && result.stdout.trim() === 'true';
}

/* 범위 키 파일(비공개) */

const KEYFILE_NOTE = '잠금 범위 키. 저장소에 넣지 않는다. 이 파일을 잃으면 잠긴 페이지를 다시 봉인하거나 코드를 바꿀 수 없다.';

function keyFilePath(ctx) {
  const given = ctx.flags.keys || process.env.VAULT_KEYS_FILE;
  if (!given) throw new Fail('범위 키 파일을 정해 주세요: --keys <파일> 또는 환경 변수 VAULT_KEYS_FILE');
  const file = path.resolve(given);
  if (isInside(ctx.repo, file)) throw new Fail('범위 키 파일은 저장소 밖에 둬야 합니다. 저장소 안의 경로는 받지 않습니다.');
  return file;
}

function loadKeyFile(file) {
  if (!fs.existsSync(file)) throw new Fail(`범위 키 파일이 없습니다: ${file} (먼저 init)`);
  const data = readJson(file, '범위 키 파일');
  const scopes = {};
  try {
    if (data.v !== 1 || data.scopes === null || typeof data.scopes !== 'object') throw new Error('shape');
    for (const [name, entry] of Object.entries(data.scopes)) {
      if (!Core.SCOPE_RE.test(name) || !Number.isSafeInteger(entry.kid) || entry.kid < 1) throw new Error('shape');
      scopes[name] = { kid: entry.kid, key: Core.fromBase64(entry.key, Core.KEY_BYTES) };
    }
  } catch {
    throw new Fail(`범위 키 파일의 형식이 맞지 않습니다: ${file}`);
  }
  return scopes;
}

// 공유 주소용 코드: { 칸 이름: 코드 }. 주소를 다시 보여 줄 수 있게 범위 키 파일에 같이 둔다. 공개 파일에는 넣지 않는다.
function loadLinks(file) {
  if (!fs.existsSync(file)) return {};
  const data = readJson(file, '범위 키 파일');
  const links = {};
  if (data === null || typeof data !== 'object' || data.links === undefined) return links;
  if (data.links === null || typeof data.links !== 'object' || Array.isArray(data.links)) throw new Fail(`범위 키 파일의 형식이 맞지 않습니다: ${file}`);
  for (const [slot, code] of Object.entries(data.links)) {
    if (!Core.SLOT_RE.test(slot) || typeof code !== 'string' || !LINK_CODE_RE.test(code)) throw new Fail(`범위 키 파일의 형식이 맞지 않습니다: ${file}`);
    links[slot] = code;
  }
  return links;
}

// links를 주지 않으면 파일에 있던 것을 그대로 둔다.
function saveKeyFile(file, scopes, links = loadLinks(file)) {
  const out = { _note: KEYFILE_NOTE, v: 1, scopes: {} };
  for (const name of Object.keys(scopes).sort()) out.scopes[name] = { kid: scopes[name].kid, key: Core.toBase64(scopes[name].key) };
  const linked = Object.keys(links).sort();
  if (linked.length) {
    out.links = {};
    for (const slot of linked) out.links[slot] = links[slot];
  }
  writeAtomic(file, `${JSON.stringify(out, null, 1)}\n`, 0o600);
}

// 칸을 지우거나 직접 정한 코드로 바꾸면 그 칸의 공유 주소는 쓸모가 없다. 키 파일을 정해 두지 않았으면 그냥 지나간다.
function forgetLink(ctx, slotId) {
  if (!ctx.flags.keys && !process.env.VAULT_KEYS_FILE) return;
  const file = keyFilePath(ctx);
  if (!fs.existsSync(file)) return;
  const links = loadLinks(file);
  if (!Object.hasOwn(links, slotId)) return;
  delete links[slotId];
  saveKeyFile(file, loadKeyFile(file), links);
}

// 공유 주소의 앞부분(끝이 /). 알 수 없으면 null.
function siteBase(ctx) {
  const given = ctx.flags.site || process.env.VAULT_SITE;
  if (given) {
    let url;
    try {
      url = new URL(given);
    } catch {
      url = null;
    }
    if (!url || !/^https?:$/.test(url.protocol) || url.search || url.hash) throw new Fail('--site는 https://로 시작하는 사이트 주소입니다(예: https://example.github.io).');
    return `${url.origin}${url.pathname.replace(/\/*$/, '/')}`;
  }
  // GitHub Pages: <이름>.github.io 저장소는 https://<이름>.github.io/, 다른 저장소는 그 아래 /<저장소>/.
  const result = spawnSync('git', ['-C', ctx.repo, 'remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const match = result.status === 0 ? /github\.com[:/]([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\s*$/.exec(result.stdout) : null;
  if (!match) return null;
  const host = `${match[1].toLowerCase()}.github.io`;
  return match[2].toLowerCase() === host ? `https://${host}/` : `https://${host}/${match[2]}/`;
}

// 코드는 주소의 # 뒤에 둔다. # 뒤는 서버로 가지 않고, 여는 화면이 읽자마자 주소에서 지운다.
function shareUrl(ctx, code, id) {
  const base = siteBase(ctx);
  if (!base) note('사이트 주소를 몰라 뒷부분만 적습니다. 앞에 사이트 주소를 붙이거나 --site로 정하세요.');
  return `${base || ''}vault/${id ? `?p=${id}` : ''}#k=${code}`;
}

function parseScopes(text) {
  const names = String(text || '').split(',').map((name) => name.trim()).filter(Boolean);
  if (!names.length) throw new Usage('--scopes에 범위 이름이 없습니다.');
  for (const name of names) if (!Core.SCOPE_RE.test(name)) throw new Fail(`범위 이름은 영소문자·숫자·-로 32자까지입니다: ${name}`);
  return [...new Set(names)];
}

// --expires 값(2026-12-31, 7d, 12h, ISO 시각)을 UTC 초 단위 ISO 문자열(YYYY-MM-DDTHH:MM:SSZ)로 바꾼다.
export function parseExpiresFlag(raw, now = Date.now()) {
  const text = String(raw || '').trim();
  if (!text) throw new Usage('--expires 값이 비어 있습니다.');
  let ms;
  const rel = /^(\d+)([hd])$/i.exec(text);
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (rel) {
    const amount = Number(rel[1]);
    const unit = rel[2].toLowerCase() === 'd' ? 24 * 60 * 60 * 1000 : 60 * 60 * 1000;
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 87600) throw new Fail('--expires 기간이 올바르지 않습니다(예: 12h, 7d).');
    ms = Math.floor((now + amount * unit) / 1000) * 1000;
  } else if (dateOnly) {
    const [y, m, d] = [Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3])];
    const dt = new Date(y, m - 1, d, 23, 59, 59, 0);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
      throw new Fail(`--expires 날짜가 올바르지 않습니다: ${text}`);
    }
    ms = dt.getTime();
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(text)) {
    const parsed = Date.parse(text);
    if (!Number.isFinite(parsed)) throw new Fail(`--expires 시각이 올바르지 않습니다: ${text}`);
    ms = Math.floor(parsed / 1000) * 1000;
  } else {
    throw new Fail('--expires는 YYYY-MM-DD, 7d, 12h 또는 ISO 시각(예: 2026-12-31T23:59:59+09:00)이어야 합니다.');
  }
  if (ms <= now) throw new Fail('--expires는 지금보다 뒤의 시각이어야 합니다.');
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/* 코드 입력 */

// 친 글자를 화면에 되돌려 쓰지 않고 한 줄을 받는다. Enter로 끝내고 Ctrl+C·Ctrl+D로 그만둔다.
export function promptHidden(label, io = { input: process.stdin, output: process.stderr }) {
  return new Promise((resolve, reject) => {
    const { input, output } = io;
    let text = '';
    output.write(label);
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    const finish = (settle, value) => {
      input.removeListener('data', onData);
      input.setRawMode(false);
      input.pause();
      output.write('\n');
      settle(value);
    };
    function onData(chunk) {
      // 화살표 같은 기능 키는 ESC로 시작하는 묶음으로 온다. 코드에 섞이지 않게 통째로 버린다.
      if (String(chunk).startsWith('\u001b')) return undefined;
      for (const ch of String(chunk)) {
        if (ch === '\r' || ch === '\n') return finish(resolve, text);
        if (ch === '\u0003' || ch === '\u0004') return finish(reject, new Fail('취소했습니다.'));
        if (ch === '\u007f' || ch === '\b') text = [...text].slice(0, -1).join('');
        else if (ch >= ' ') text += ch;
      }
      return undefined;
    }
    input.on('data', onData);
  });
}

async function readCode(ctx, { confirm }) {
  let text;
  if (ctx.flags['code-file']) {
    try {
      text = fs.readFileSync(ctx.flags['code-file'], 'utf8');
    } catch {
      throw new Fail('코드 파일을 읽을 수 없습니다.');
    }
    if (/[\r\n]/.test(text.trim())) throw new Fail('코드 파일은 한 줄이어야 합니다.');
  } else if (process.env.VAULT_CODE !== undefined) {
    text = process.env.VAULT_CODE;
  } else if (process.stdin.isTTY) {
    text = await promptHidden('코드: ');
    if (confirm && (await promptHidden('코드 한 번 더: ')) !== text) throw new Fail('두 번 넣은 코드가 서로 다릅니다.');
  } else {
    throw new Fail('코드를 넣을 방법이 없습니다. 터미널에서 실행하거나 --code-file 또는 VAULT_CODE를 쓰세요.');
  }
  try {
    return Core.normalizeCode(text);
  } catch {
    throw new Fail('코드가 비어 있습니다.');
  }
}

// 무작위로 만든 코드라고 보고 어림한 값이다. 사람이 지은 코드는 이보다 훨씬 약하다. 값 자체는 화면에 내지 않는다.
export function looksWeak(code) {
  const chars = [...code];
  if (new Set(chars).size <= 4) return true;
  const words = code.split(/[\s\-_.,/]+/).filter(Boolean);
  if (words.length >= 3 && words.every((word) => /^\p{L}{2,}$/u.test(word))) return words.length * 12.9 < 50;
  let pool = 0;
  if (/[0-9]/.test(code)) pool += 10;
  if (/[a-z]/.test(code)) pool += 26;
  if (/[A-Z]/.test(code)) pool += 26;
  if (/[^0-9A-Za-z]/.test(code)) pool += 33;
  return chars.length * Math.log2(Math.max(pool, 2)) < 50;
}

/* 공개 파일: 열쇠 칸과 목록 */

const keysJsonPath = (ctx) => path.join(ctx.vault, 'keys.json');
const indexPath = (ctx) => path.join(ctx.vault, 'index.enc.json');
const bundlePath = (ctx, id) => path.join(ctx.vault, 'b', `${id}.enc.json`);

function loadSlots(ctx) {
  const file = keysJsonPath(ctx);
  if (!fs.existsSync(file)) return { v: Core.KEYS_VERSION, rev: 1, slots: [] };
  const data = readJson(file, '열쇠 칸 파일');
  let rev;
  try {
    rev = Core.readKeysRev(data);
    Core.readKeysFile(data);
  } catch {
    throw new Fail(`열쇠 칸 파일의 형식이 맞지 않습니다: ${file}`);
  }
  return { v: Core.KEYS_VERSION, rev, slots: data.slots };
}

function saveSlots(ctx, file) {
  writeAtomic(keysJsonPath(ctx), publicJson({ v: Core.KEYS_VERSION, rev: file.rev, slots: file.slots }));
}

function loadIndex(ctx) {
  const file = indexPath(ctx);
  if (!fs.existsSync(file)) return { v: Core.INDEX_VERSION, lists: {} };
  const data = readJson(file, '목록 파일');
  try {
    Core.readIndexFile(data);
  } catch {
    throw new Fail(`목록 파일의 형식이 맞지 않습니다: ${file}`);
  }
  return data;
}

function saveIndex(ctx, index) {
  const lists = {};
  for (const scope of Object.keys(index.lists).sort()) lists[scope] = index.lists[scope];
  writeAtomic(indexPath(ctx), publicJson({ v: Core.INDEX_VERSION, lists }));
}

// 키 파일의 범위마다 암호화·복호화 키를 한 번만 만든다.
function scopeKeys(scopes) {
  const cache = new Map();
  return async (name) => {
    if (!scopes[name]) throw new Fail(`키 파일에 없는 범위입니다: ${name}`);
    if (!cache.has(name)) cache.set(name, await Core.importScopeKey(scopes[name].key, { usages: ['encrypt', 'decrypt'] }));
    return { kid: scopes[name].kid, key: cache.get(name) };
  };
}

async function readList(index, scope, keyOf) {
  const envelope = index.lists[scope];
  if (!envelope) return [];
  const { kid, key } = await keyOf(scope);
  if (envelope.kid !== kid) throw new Fail(`목록(${scope})의 키 번호가 키 파일과 다릅니다.`);
  try {
    return await Core.decryptIndexList(key, envelope);
  } catch {
    throw new Fail(`목록(${scope})을 키 파일로 풀 수 없습니다.`);
  }
}

async function writeList(index, scope, pages, keyOf) {
  if (!pages.length) {
    delete index.lists[scope];
    return;
  }
  const { kid, key } = await keyOf(scope);
  const clean = pages.map((page) => ({ id: page.id, title: page.title, ...(page.summary ? { summary: page.summary } : {}) }));
  index.lists[scope] = await Core.encryptEnvelope(key, { scope, kid, name: Core.INDEX_NAME }, { pages: clean });
}

/* 페이지를 파일 하나로 묶기 */

const RAW_ELEMENTS = new Set(['script', 'style', 'textarea', 'title']);
const TAG_RE = /<\/?([a-zA-Z][^\s/>]*)(?:"[^"]*"|'[^']*'|[^'">])*>/y;
const ATTR_RE = /(\s*)([^\s"'<>/=]+)(?:(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const NAV_TAGS = new Set(['a', 'area', 'form']);
const URL_ATTRS = new Set(['href', 'src', 'poster', 'action']);

// 주석, 태그, 통째로 다뤄야 하는 요소(script, style …), 그 사이의 글로 나눈다. 완전한 HTML 파서는 아니다.
function scanHtml(html) {
  const tokens = [];
  let textStart = 0;
  let i = 0;
  const flush = (end) => {
    if (end > textStart) tokens.push({ type: 'text', value: html.slice(textStart, end) });
  };
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      const stop = end === -1 ? html.length : end + 3;
      flush(lt);
      tokens.push({ type: 'comment', value: html.slice(lt, stop) });
      i = textStart = stop;
      continue;
    }
    TAG_RE.lastIndex = lt;
    const match = TAG_RE.exec(html);
    if (!match) {
      i = lt + 1;
      continue;
    }
    flush(lt);
    const name = match[1].toLowerCase();
    const closing = match[0][1] === '/';
    let end = lt + match[0].length;
    if (!closing && RAW_ELEMENTS.has(name)) {
      const closeRe = new RegExp(`</${name}\\s*>`, 'ig');
      closeRe.lastIndex = end;
      const close = closeRe.exec(html);
      tokens.push({ type: 'raw', name, open: match[0], content: html.slice(end, close ? close.index : html.length), close: close ? close[0] : '' });
      end = close ? close.index + close[0].length : html.length;
    } else {
      tokens.push({ type: 'tag', name, closing, value: match[0] });
    }
    i = textStart = end;
  }
  flush(html.length);
  return tokens;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeEntities = (text) => text.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g,
  (all, dec, hex, named) => (named ? ENTITIES[named] : String.fromCodePoint(dec ? Number(dec) : parseInt(hex, 16))));
const encodeAttr = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function tagParts(tag) {
  const head = /^<\/?[^\s/>]+/.exec(tag)[0];
  const tail = /\s*\/?>$/.exec(tag)[0];
  return { head, body: tag.slice(head.length, tag.length - tail.length), tail };
}

function attrsOf(tag) {
  const out = new Map();
  for (const m of tagParts(tag).body.matchAll(ATTR_RE)) {
    const name = m[2].toLowerCase();
    if (!out.has(name)) out.set(name, decodeEntities(m[4] ?? m[5] ?? m[6] ?? ''));
  }
  return out;
}

// change(name, value): undefined면 그대로, null이면 지우고, 문자열이면 그 값으로 바꾼다. 손대지 않은 속성은 글자 그대로 남는다.
function rewriteTag(tag, change) {
  const { head, body, tail } = tagParts(tag);
  let out = head;
  let last = 0;
  for (const m of body.matchAll(ATTR_RE)) {
    out += body.slice(last, m.index);
    last = m.index + m[0].length;
    const next = change(m[2].toLowerCase(), decodeEntities(m[4] ?? m[5] ?? m[6] ?? ''));
    if (next === null) continue;
    out += next === undefined ? m[0] : `${m[1] || ' '}${m[2]}="${encodeAttr(next)}"`;
  }
  return out + body.slice(last) + tail;
}

function refKind(value) {
  const text = value.trim();
  // '?'로 시작하는 주소는 지금 주소에 질의만 바꾸는 것이라 고치지 않는다.
  if (!text || text.startsWith('#') || text.startsWith('?')) return 'skip';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text)) return /^https?:/i.test(text) ? 'remote' : 'skip';
  if (text.startsWith('//')) return 'remote';
  if (/[{}]|\$\{|<%/.test(text)) return 'skip';
  return text.startsWith('/') ? 'root' : 'relative';
}

// 페이지의 원래 사이트 주소에서 사이트 루트가 디스크의 어디인지 찾는다. 맞지 않으면 null(루트 기준 주소의 파일은 못 읽는다).
function siteRootOf(file, sitePath) {
  const parts = sitePath.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
  let current = sitePath.endsWith('/') ? path.dirname(file) : file;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const base = path.basename(current);
    if (process.platform === 'win32' ? base.toLowerCase() !== parts[i].toLowerCase() : base !== parts[i]) return null;
    current = path.dirname(current);
  }
  return current;
}

function dataUri(file, limit = ASSET_LIMIT) {
  const mime = file && MIME[path.extname(file).toLowerCase()];
  if (!mime || !fs.existsSync(file)) return null;
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > limit) return null;
  return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
}

function bundlePage(file, sitePath) {
  const notes = { warnings: new Set(), remote: new Set(), stillPublic: new Set() };
  const siteRoot = siteRootOf(file, sitePath);
  const page = { disk: file, site: sitePath };

  // from: 그 주소를 적은 파일(페이지나 CSS)의 디스크 경로와 사이트 주소.
  function resolveRef(value, from) {
    const url = new URL(value.trim(), `https://vault.invalid${from.site}`);
    const site = `${url.pathname}${url.search}${url.hash}`;
    let disk = null;
    if (url.origin === 'https://vault.invalid') {
      if (refKind(value) === 'root') {
        disk = siteRoot ? path.join(siteRoot, decodeURIComponent(url.pathname)) : null;
      } else {
        const relativePart = value.trim().split(/[?#]/)[0];
        disk = path.resolve(path.dirname(from.disk), decodeURIComponent(relativePart));
      }
    }
    return { site, pathname: url.pathname, disk: disk && fs.existsSync(disk) && fs.statSync(disk).isFile() ? disk : null };
  }

  function processCss(css, from) {
    if (/@import\b/i.test(css)) notes.warnings.add(`@import는 따라가지 않습니다(${path.basename(from.disk)}).`);
    return css.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/g, (all, a, b, c) => {
      const value = a ?? b ?? c;
      const kind = refKind(value);
      if (kind === 'remote') notes.remote.add(value);
      if (kind === 'skip' || kind === 'remote') return all;
      const ref = resolveRef(value, from);
      const inlined = dataUri(ref.disk);
      if (inlined) return `url("${inlined}")`;
      notes.stillPublic.add(ref.site);
      return `url("${ref.site}")`;
    }).replace(/<\/style/gi, '<\\/style');
  }

  function checkScript(js, label) {
    if (/serviceWorker\s*\.\s*register/.test(js)) notes.warnings.add(`서비스 워커를 등록하는 코드가 있습니다(${label}). 잠긴 페이지에서는 범위가 달라 동작하지 않습니다.`);
    if (/\bfetch\s*\(\s*["'`](?![a-zA-Z][a-zA-Z0-9+.-]*:|\/)/.test(js)) notes.warnings.add(`스크립트가 상대 주소로 fetch합니다(${label}). 주소가 vault/ 기준으로 바뀌므로 확인하세요.`);
    if (/new\s+URL\s*\(\s*["'`]\.{0,2}\//.test(js)) notes.warnings.add(`스크립트가 상대 주소로 URL을 만듭니다(${label}). 확인하세요.`);
    if (/\bimport\s*\(|^\s*import\s[^;]*\bfrom\b/m.test(js)) notes.warnings.add(`스크립트가 다른 모듈을 import합니다(${label}). 그 파일은 묶음에 들어가지 않습니다.`);
    if (js.includes('<!--')) notes.warnings.add(`스크립트에 <!-- 가 있습니다(${label}). 묶은 뒤 동작을 확인하세요.`);
  }

  const deferred = [];

  function handleScript(token) {
    const attrs = attrsOf(token.open);
    const type = (attrs.get('type') || '').trim().toLowerCase();
    const isCode = !type || /javascript|ecmascript|module/.test(type);
    const src = attrs.get('src');
    if (src === undefined || !src.trim()) {
      if (isCode) checkScript(token.content, '페이지 안의 스크립트');
      return token.open + token.content + token.close;
    }
    const kind = refKind(src);
    if (kind === 'remote') notes.remote.add(src);
    if (kind === 'remote' || kind === 'skip') return token.open + token.content + token.close;
    const ref = resolveRef(src, page);
    if (!ref.disk) {
      notes.warnings.add(`스크립트 파일을 찾지 못해 주소만 고쳤습니다: ${src}`);
      notes.stillPublic.add(ref.site);
      return rewriteTag(token.open, (name) => (name === 'src' ? ref.site : undefined)) + token.content + token.close;
    }
    const js = fs.readFileSync(ref.disk, 'utf8');
    if (isCode) checkScript(js, path.basename(ref.disk));
    const open = rewriteTag(token.open, (name) => (['src', 'integrity', 'crossorigin', 'defer', 'async'].includes(name) ? null : undefined));
    const inline = `${open}\n${js.replace(/<\/script/gi, '<\\/script')}\n</script>`;
    // defer·async인 고전 스크립트는 문서를 다 읽은 뒤에 실행된다. 페이지 안에 넣으면 그 자리에서 바로 실행되므로 본문 끝으로 옮긴다.
    if (type !== 'module' && (attrs.has('defer') || attrs.has('async'))) {
      if (attrs.has('async')) notes.warnings.add(`async 스크립트를 본문 끝으로 옮겼습니다: ${path.basename(ref.disk)}`);
      deferred.push(inline);
      return '';
    }
    return inline;
  }

  function handleLink(token, attrs) {
    const rel = (attrs.get('rel') || '').toLowerCase().split(/\s+/).filter(Boolean);
    const href = attrs.get('href');
    if (href === undefined) return token.value;
    const kind = refKind(href);
    if (kind === 'remote') notes.remote.add(href);
    if (kind === 'remote' || kind === 'skip') return token.value;
    // 미리 받아 두라는 표시는 뺀다. 가리키는 파일은 묶음 안에 들어갔거나, 들어가지 못했으면 쓰이는 자리에서 따로 알린다.
    if (rel.some((name) => ['preload', 'modulepreload', 'prefetch'].includes(name))) return '';
    const ref = resolveRef(href, page);
    const absolute = () => rewriteTag(token.value, (name) => (name === 'href' ? ref.site : undefined));
    if (rel.includes('stylesheet')) {
      const simple = [...attrs.keys()].every((name) => ['rel', 'href', 'type', 'media', 'id'].includes(name));
      if (ref.disk && simple) {
        const extra = ['media', 'id'].filter((name) => attrs.has(name)).map((name) => ` ${name}="${encodeAttr(attrs.get(name))}"`).join('');
        return `<style${extra}>\n${processCss(fs.readFileSync(ref.disk, 'utf8'), { disk: ref.disk, site: ref.pathname })}\n</style>`;
      }
      notes.warnings.add(`스타일시트를 묶음에 넣지 못해 주소만 고쳤습니다: ${href}`);
      notes.stillPublic.add(ref.site);
      return absolute();
    }
    if (rel.includes('manifest')) notes.warnings.add('웹 앱 매니페스트가 있습니다. 잠긴 페이지는 vault/ 주소에서 열리므로 홈 화면 설치 동작이 달라집니다.');
    const inlined = rel.some((name) => name.includes('icon')) ? dataUri(ref.disk) : null;
    if (inlined) return rewriteTag(token.value, (name) => (name === 'href' ? inlined : undefined));
    if (!rel.includes('canonical') && !rel.includes('alternate')) notes.stillPublic.add(ref.site);
    return absolute();
  }

  function handleTag(token) {
    const attrs = attrsOf(token.value);
    if (token.name === 'link') return handleLink(token, attrs);
    if (token.name === 'base') notes.warnings.add('<base>가 있습니다. 주소 계산이 달라질 수 있으니 확인하세요.');
    if (token.name === 'meta' && (attrs.get('http-equiv') || '').toLowerCase() === 'refresh') notes.warnings.add('<meta http-equiv="refresh">가 있습니다. 넘어가는 주소를 확인하세요.');
    if (attrs.has('srcset')) notes.warnings.add(`srcset은 고치지 않습니다(<${token.name}>).`);
    if ((attrs.get('href') || '').trim().startsWith('?')) notes.warnings.add('질의만 바꾸는 링크(?…)가 있습니다. 잠긴 페이지의 주소(vault/?p=…)에서는 다르게 동작합니다.');
    return rewriteTag(token.value, (name, value) => {
      if (!URL_ATTRS.has(name)) return undefined;
      const kind = refKind(value);
      if (kind === 'remote' && !NAV_TAGS.has(token.name)) notes.remote.add(value);
      if (kind !== 'relative' && kind !== 'root') return undefined;
      const ref = resolveRef(value, page);
      if (token.name === 'img' && name === 'src') {
        const inlined = dataUri(ref.disk);
        if (inlined) return inlined;
      }
      if (!NAV_TAGS.has(token.name)) notes.stillPublic.add(ref.site);
      return kind === 'relative' ? ref.site : undefined;
    });
  }

  let html = scanHtml(fs.readFileSync(file, 'utf8')).map((token) => {
    if (token.type === 'text' || token.type === 'comment') return token.value;
    if (token.type === 'raw') {
      if (token.name === 'script') return handleScript(token);
      if (token.name === 'style') return token.open + processCss(token.content, page) + token.close;
      return token.open + token.content + token.close;
    }
    return token.closing ? token.value : handleTag(token);
  }).join('');

  if (deferred.length) {
    const block = `${deferred.join('\n')}\n`;
    const at = html.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
    html = at === -1 ? `${html}\n${block}` : html.slice(0, at) + block + html.slice(at);
  }
  const warnings = [...notes.warnings];
  if (notes.remote.size) warnings.push(`외부에서 불러오는 자원 ${notes.remote.size}개는 그대로 둡니다: ${[...notes.remote].sort().join(', ')}`);
  if (notes.stillPublic.size) warnings.push(`묶음에 넣지 않은 파일 ${notes.stillPublic.size}개는 공개 주소에서 그대로 불러옵니다(잠기지 않습니다): ${[...notes.stillPublic].sort().join(', ')}`);
  return { html, warnings };
}

/* 명령 */

async function cmdInit(ctx) {
  const file = keyFilePath(ctx);
  // 기본 범위: me(나만), family(가족도), trip(여행 멤버와 같이).
  const names = parseScopes(ctx.flags.scopes || 'me,family,trip');
  const scopes = fs.existsSync(file) ? loadKeyFile(file) : {};
  const created = names.filter((name) => !scopes[name]);
  if (!created.length) {
    say(`이미 있는 범위입니다: ${names.join(', ')}. 바꾼 것이 없습니다.`);
    return;
  }
  for (const name of created) scopes[name] = { kid: 1, key: Core.randomBytes(Core.KEY_BYTES) };
  saveKeyFile(file, scopes);
  say(`범위 키를 만들었습니다: ${created.join(', ')}`);
  say(`키 파일: ${file}`);
  say('이 파일을 저장소 밖의 안전한 곳에 백업하세요. 잃으면 복구할 수 없습니다.');
  if (insideSomeWorkTree(path.dirname(file))) warn('키 파일이 다른 git 작업 트리 안에 있습니다. 커밋하지 마세요.');
}

async function cmdSlot(ctx) {
  const action = ctx.words[1];
  if (action === 'list') {
    const file = loadSlots(ctx);
    note(`열쇠 판번호(rev): ${file.rev}`);
    if (!file.slots.length) say('열쇠 칸이 없습니다.');
    const now = Date.now();
    for (const slot of file.slots) {
      let extra = '';
      if (slot.expires) {
        const expired = Date.parse(slot.expires) <= now;
        extra = `\t${expired ? '만료됨' : '만료'}:${slot.expires}`;
      }
      say(`${slot.id}\t${Object.keys(slot.keys).sort().join(',')}\t${slot.iterations}회${extra}`);
    }
    return;
  }
  if (action === 'revoke') {
    if (!fs.existsSync(keysJsonPath(ctx))) throw new Fail('열쇠 칸 파일이 없습니다.');
    const file = loadSlots(ctx);
    file.rev += 1;
    saveSlots(ctx, file);
    say(`열쇠 판번호를 ${file.rev}(으)로 올렸습니다. 브라우저에 저장된 모든 키는 다음 접속 때 만료됩니다.`);
    return;
  }
  const id = ctx.flags.slot;
  if (!id) throw new Usage('--slot <이름>이 필요합니다.');
  if (!Core.SLOT_RE.test(id)) throw new Fail('칸 이름은 영소문자·숫자·-로 32자까지입니다.');
  const file = loadSlots(ctx);
  const at = file.slots.findIndex((slot) => slot.id === id);

  if (action === 'remove') {
    if (at === -1) throw new Fail(`그런 칸이 없습니다: ${id}`);
    file.slots.splice(at, 1);
    file.rev += 1;
    saveSlots(ctx, file);
    forgetLink(ctx, id);
    say(`열쇠 칸 '${id}'을(를) 지웠습니다 (열쇠 판번호 ${file.rev}). 브라우저에 저장된 모든 키는 다음 접속 때 만료됩니다.`);
    say('이전 커밋의 칸은 예전 코드로 계속 열립니다.');
    return;
  }
  if (action !== 'add') throw new Usage('slot 뒤에는 add, remove, revoke, list 중 하나가 옵니다.');

  const keyFile = keyFilePath(ctx);
  const scopes = loadKeyFile(keyFile);
  const names = parseScopes(ctx.flags.scopes);
  for (const name of names) if (!scopes[name]) throw new Fail(`키 파일에 없는 범위입니다: ${name} (init --scopes ${name})`);
  // 공유 주소용 칸: 코드를 묻지 않고 만든다. 주소를 가진 사람은 누구나 열 수 있으므로 나만 보는 범위는 받지 않는다.
  const linked = ctx.flags.link === true;
  if (linked && (ctx.flags['code-file'] || process.env.VAULT_CODE !== undefined)) {
    throw new Usage('--link는 코드를 직접 만듭니다. --code-file이나 VAULT_CODE와 같이 쓸 수 없습니다.');
  }
  if (linked && names.includes('me')) throw new Fail('me 범위는 공유 주소용 칸에 넣을 수 없습니다. 주소를 가진 사람은 누구나 그 칸을 엽니다.');
  const expires = ctx.flags.expires !== undefined ? parseExpiresFlag(ctx.flags.expires) : undefined;
  // 무작위 128비트 코드는 대입할 수 없으므로 반복 횟수를 낮춰 여는 시간을 줄인다.
  let iterations = linked ? Core.MIN_ITERATIONS : Core.KDF_ITERATIONS;
  if (ctx.flags.iterations !== undefined) {
    iterations = Number(ctx.flags.iterations);
    if (!Number.isInteger(iterations) || iterations < Core.MIN_ITERATIONS || iterations > Core.MAX_ITERATIONS) {
      throw new Fail(`--iterations는 ${Core.MIN_ITERATIONS} 이상 ${Core.MAX_ITERATIONS} 이하의 정수입니다.`);
    }
  }
  if (at === -1 && file.slots.length >= Core.MAX_SLOTS) throw new Fail(`열쇠 칸은 ${Core.MAX_SLOTS}개까지입니다.`);
  const code = linked ? Core.randomId(16) : await readCode(ctx, { confirm: true });
  if (!linked) {
    // 같은 코드로 칸을 둘 만들면 앞의 칸만 열린다. 헷갈리지 않게 막는다.
    const others = { v: file.v, rev: file.rev, slots: file.slots.filter((slot) => slot.id !== id) };
    const clash = await Core.openKeys(code, others, { ignoreExpiry: true }).then((opened) => opened.slot, () => null);
    if (clash) throw new Fail(`이 코드는 이미 다른 칸(${clash})을 엽니다. 칸마다 다른 코드를 쓰세요.`);
    if (looksWeak(code)) {
      warn('코드가 짧거나 단순해 보입니다. 암호문은 공개돼 있어 횟수 제한 없이 대입할 수 있습니다.');
      warn('생성기로 만든 무작위 단어 5개 이상이나 무작위 영소문자·숫자 12자 이상을 권합니다. 이름·날짜·익숙한 단어는 훨씬 약합니다.');
    }
  }
  const picked = Object.fromEntries(names.map((name) => [name, scopes[name]]));
  const slot = await Core.createSlot(code, id, picked, { iterations, ...(expires ? { expires } : {}) });
  if (at === -1) file.slots.push(slot);
  else file.slots[at] = slot;
  saveSlots(ctx, file);
  if (linked) saveKeyFile(keyFile, scopes, { ...loadLinks(keyFile), [id]: code });
  else forgetLink(ctx, id);
  say(`열쇠 칸 '${id}'을(를) ${at === -1 ? '만들었습니다' : '바꿨습니다'} (범위: ${names.join(', ')}${expires ? `, 만료: ${expires}` : ''}).`);
  if (at !== -1) say('이전 커밋의 칸은 예전 코드로 계속 열립니다. 예전 코드가 새어 나갔다면 rotate로 범위 키도 바꾸세요.');
  if (linked) {
    say(`공유 주소(이 주소를 가진 사람은 ${names.join(', ')} 범위를 엽니다):`);
    say(`  ${shareUrl(ctx, code)}`);
    say(`페이지 하나의 주소: node scripts/vault_seal.mjs link --slot ${id} --id <id>`);
  }
}

// --link로 만든 칸의 공유 주소를 다시 보여 준다. 주소는 표준 출력에 한 줄로만 나온다.
async function cmdLink(ctx) {
  const id = ctx.flags.slot;
  if (!id) throw new Usage('--slot <이름>이 필요합니다.');
  const keyFile = keyFilePath(ctx);
  loadKeyFile(keyFile);
  const links = loadLinks(keyFile);
  if (!Object.hasOwn(links, id)) throw new Fail(`공유 주소용 칸이 아닙니다: ${id} (slot add --slot ${id} --scopes <범위> --link로 만듭니다)`);
  const slot = loadSlots(ctx).slots.find((entry) => entry.id === id);
  // 금고를 되돌렸거나 칸을 다른 데서 바꿨으면 키 파일의 코드가 맞지 않는다. 열리지 않는 주소를 내놓지 않는다.
  let openError = null;
  const opened = slot
    ? await Core.openKeys(links[id], { v: Core.KEYS_VERSION, rev: 1, slots: [slot] }).catch((error) => { openError = error; return null; })
    : null;
  if (!opened) {
    if (openError && openError.code === 'expired') {
      throw new Fail(`칸 '${id}'은(는) 만료되었습니다 (${slot.expires}). slot add --slot ${id} --scopes <범위> --link로 다시 만드세요.`);
    }
    throw new Fail(`키 파일의 코드가 지금의 칸 '${id}'과 맞지 않습니다. slot add --slot ${id} --scopes <범위> --link로 다시 만드세요.`);
  }
  const pageId = ctx.flags.id;
  if (pageId !== undefined) {
    if (!Core.ID_RE.test(pageId)) throw new Usage('--id는 영소문자·숫자 8~64자입니다.');
    const target = bundlePath(ctx, pageId);
    if (!fs.existsSync(target)) throw new Fail(`그 id의 묶음이 없습니다: ${pageId}`);
    let scope;
    try {
      scope = Core.readEnvelope(readJson(target, '묶음')).scope;
    } catch {
      throw new Fail(`묶음 ${pageId}을(를) 읽을 수 없습니다.`);
    }
    if (!slot.keys[scope]) throw new Fail(`칸 '${id}'은(는) 그 페이지의 범위(${scope})를 열지 않습니다.`);
  }
  say(shareUrl(ctx, links[id], pageId));
  note(`이 주소를 가진 사람은 ${Object.keys(slot.keys).sort().join(', ')} 범위를 엽니다${slot.expires ? ` (만료: ${slot.expires})` : ''}.`);
}

function sourceFile(ctx, what) {
  const given = ctx.words[1];
  if (!given) throw new Usage(`${what} 파일을 정해 주세요.`);
  const file = path.resolve(given);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Fail(`파일이 없습니다: ${given}`);
  const tracked = gitTracks(ctx.repo, file);
  if (tracked && !ctx.flags['allow-tracked']) {
    throw new Fail('이 파일은 저장소가 추적 중이라 이미 공개돼 있습니다. 평문을 저장소 밖으로 옮긴 뒤 봉인하세요.\n'
      + '      지금 공개된 페이지를 처음 잠그는 것이라면 --allow-tracked를 붙이고, 봉인한 뒤 평문을 저장소에서 내리세요.');
  }
  return { file, tracked };
}

function scopeFlag(ctx, scopes) {
  const scope = ctx.flags.scope;
  if (!scope) throw new Usage('--scope <범위>가 필요합니다.');
  if (!scopes[scope]) throw new Fail(`키 파일에 없는 범위입니다: ${scope}`);
  return scope;
}

const kb = (bytes) => `${Math.max(1, Math.round(bytes / 1024))} KB`;

async function cmdSeal(ctx) {
  const scopes = loadKeyFile(keyFilePath(ctx));
  const keyOf = scopeKeys(scopes);
  const scope = scopeFlag(ctx, scopes);
  const title = (ctx.flags.title || '').trim();
  if (!title) throw new Usage('--title <제목>이 필요합니다.');
  const summary = (ctx.flags.summary || '').trim();
  const { file, tracked } = sourceFile(ctx, '봉인할 HTML');

  let sitePath = ctx.flags['site-path'];
  if (sitePath === undefined) {
    sitePath = isInside(ctx.repo, file) ? `/${toPosix(path.relative(realish(ctx.repo), realish(file)))}` : `/${path.basename(file)}`;
  }
  if (!sitePath.startsWith('/') || sitePath.includes('?') || sitePath.includes('#')) throw new Fail('--site-path는 /로 시작하는 사이트 경로입니다(예: /trips/plan.html).');

  const { html, warnings } = bundlePage(file, sitePath);
  let id = ctx.flags.id;
  if (id !== undefined && !Core.ID_RE.test(id)) throw new Fail('--id는 영소문자·숫자 8~64자입니다.');
  if (id === undefined) {
    do id = Core.randomId(12); while (fs.existsSync(bundlePath(ctx, id)));
  }

  const index = loadIndex(ctx);
  const lists = {};
  for (const name of Object.keys(index.lists)) if (scopes[name]) lists[name] = await readList(index, name, keyOf);
  lists[scope] = lists[scope] || [];
  const entry = { id, title, ...(summary ? { summary } : {}) };

  const { kid, key } = await keyOf(scope);
  const target = bundlePath(ctx, id);
  // 내용이 같으면 묶음을, 항목이 같으면 목록을 다시 쓰지 않는다(IV만 달라진 파일로 커밋이 생기지 않게 한다).
  let bundleChanged = true;
  if (fs.existsSync(target)) {
    const previous = await Core.decryptPage(key, readJson(target, '묶음'), id).catch(() => null);
    bundleChanged = previous !== html;
  }
  if (bundleChanged) {
    const envelope = await Core.encryptEnvelope(key, { scope, kid, name: Core.bundleName(id) }, { type: 'page', html }, { block: Core.PAD_PAGE });
    writeAtomic(target, publicJson(envelope));
  }

  // 같은 id가 다른 범위의 목록에 있었으면 거기서는 뺀다.
  let listChanged = false;
  for (const name of Object.keys(lists)) {
    const before = lists[name];
    let after;
    if (name === scope) {
      const at = before.findIndex((page) => page.id === id);
      if (at !== -1 && before[at].title === title && (before[at].summary || '') === summary) continue;
      after = at === -1 ? [...before, entry] : before.map((page) => (page.id === id ? entry : page));
    } else {
      after = before.filter((page) => page.id !== id);
      if (after.length === before.length) continue;
    }
    await writeList(index, name, after, keyOf);
    listChanged = true;
  }
  if (listChanged) saveIndex(ctx, index);

  if (!bundleChanged && !listChanged) {
    say(`바뀐 것이 없습니다: vault/b/${id}.enc.json`);
    for (const text of warnings) warn(text);
    return;
  }
  say(`봉인했습니다: vault/b/${id}.enc.json (범위 ${scope}, 평문 ${kb(Buffer.byteLength(html))})`);
  say(`여는 주소: vault/?p=${id}`);
  // 이 범위를 여는 공유 주소용 칸이 있으면 주소를 보는 명령을 알려 준다(주소 자체는 여기에 적지 않는다).
  const links = loadLinks(keyFilePath(ctx));
  for (const slot of loadSlots(ctx).slots) {
    if (Object.hasOwn(links, slot.id) && slot.keys[scope]) say(`공유 주소 보기: node scripts/vault_seal.mjs link --slot ${slot.id} --id ${id}`);
  }
  say(`다시 봉인할 때: --id ${id}`);
  for (const text of warnings) warn(text);
  if (tracked) {
    say(`이 페이지의 평문이 아직 저장소에 있습니다. 공개 트리에서 내리세요: git rm -- ${toPosix(path.relative(realish(ctx.repo), realish(file)))}`);
    say('이전 커밋에는 평문이 그대로 남습니다.');
  }
  say('커밋은 vault/만: git add vault && git commit -m "vault: update"');
}

function looksLikeKeyFile(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return false;
  if (payload._note === KEYFILE_NOTE) return true;
  if (payload.scopes === null || typeof payload.scopes !== 'object' || Array.isArray(payload.scopes)) return false;
  return Object.values(payload.scopes).some((entry) => entry !== null
    && typeof entry === 'object'
    && !Array.isArray(entry)
    && Number.isSafeInteger(entry.kid)
    && typeof entry.key === 'string');
}

async function cmdData(ctx) {
  const keyFile = keyFilePath(ctx);
  const scopes = loadKeyFile(keyFile);
  const scope = scopeFlag(ctx, scopes);
  const out = (ctx.flags.out || '').replace(/^\/+/, '');
  try {
    Core.checkName(out);
  } catch {
    throw new Usage('--out <사이트 경로>가 필요합니다(예: data/sample.enc.json).');
  }
  if (out.startsWith('vault/')) throw new Fail('vault/ 아래는 묶음과 목록의 자리입니다. 다른 경로를 쓰세요.');
  const { file } = sourceFile(ctx, '봉인할 JSON');
  if (samePath(file, keyFile)) throw new Fail('범위 키 파일 자체는 데이터로 봉인할 수 없습니다. 입력 파일 경로를 확인해 주세요.');
  const payload = readJson(file, 'JSON');
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw new Fail('JSON의 맨 위는 객체여야 합니다.');
  if (looksLikeKeyFile(payload)) throw new Fail('범위 키 파일 형식의 JSON은 데이터로 봉인할 수 없습니다. 입력 파일을 확인해 주세요.');
  const { kid, key } = await scopeKeys(scopes)(scope);
  const target = path.join(ctx.repo, ...out.split('/'));
  if (fs.existsSync(target)) {
    const previous = await Core.decryptEnvelope(key, readJson(target, '데이터 파일'), out).catch(() => null);
    if (previous && JSON.stringify(previous) === JSON.stringify(payload)) {
      say(`바뀐 것이 없습니다: ${out}`);
      return;
    }
  }
  writeAtomic(target, publicJson(await Core.encryptEnvelope(key, { scope, kid, name: out }, payload)));
  say(`봉인했습니다: ${out} (범위 ${scope})`);
}

async function cmdRemove(ctx) {
  const scopes = loadKeyFile(keyFilePath(ctx));
  const keyOf = scopeKeys(scopes);
  const id = ctx.flags.id;
  if (!id || !Core.ID_RE.test(id)) throw new Usage('--id <id>가 필요합니다.');
  const index = loadIndex(ctx);
  let found = false;
  for (const name of Object.keys(index.lists)) {
    if (!scopes[name]) continue;
    const before = await readList(index, name, keyOf);
    const after = before.filter((page) => page.id !== id);
    if (after.length === before.length) continue;
    found = true;
    await writeList(index, name, after, keyOf);
  }
  const target = bundlePath(ctx, id);
  if (fs.existsSync(target)) {
    fs.unlinkSync(target);
    found = true;
  }
  if (!found) throw new Fail(`그 id의 묶음이 없습니다: ${id}`);
  saveIndex(ctx, index);
  say(`지웠습니다: ${id}. 이전 커밋의 암호문은 남습니다.`);
}

// 범위 키를 새로 만들고 그 범위의 묶음과 목록을 새 키로 다시 암호화한다. 코드가 새어 나갔을 때 쓴다.
// 이미 올라간 예전 암호문은 예전 키로 계속 열린다. 지키는 것은 이 뒤에 봉인하는 내용이다.
async function cmdRotate(ctx) {
  const file = keyFilePath(ctx);
  const scopes = loadKeyFile(file);
  const scope = scopeFlag(ctx, scopes);
  const keyOf = scopeKeys(scopes);
  const old = await keyOf(scope);

  // 먼저 모두 읽어서 푼다. 하나라도 풀리지 않으면 아무것도 바꾸지 않는다.
  const index = loadIndex(ctx);
  const pages = await readList(index, scope, keyOf);
  const slots = loadSlots(ctx);
  const dir = path.join(ctx.vault, 'b');
  const bundles = [];
  for (const fileName of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []) {
    const id = fileName.endsWith('.enc.json') ? fileName.slice(0, -'.enc.json'.length) : '';
    if (!Core.ID_RE.test(id)) continue;
    const envelope = readJson(path.join(dir, fileName), '묶음');
    try {
      if (Core.readEnvelope(envelope).scope !== scope) continue;
      if (envelope.kid !== old.kid) throw new Error('kid');
      bundles.push({ id, html: await Core.decryptPage(old.key, envelope, id) });
    } catch {
      throw new Fail(`묶음 ${id}을(를) 키 파일로 풀 수 없습니다. 바꾼 것이 없습니다. 먼저 verify로 확인하세요.`);
    }
  }

  const next = { kid: scopes[scope].kid + 1, key: Core.randomBytes(Core.KEY_BYTES) };
  const nextKey = await Core.importScopeKey(next.key, { usages: ['encrypt'] });
  // 공개 파일을 먼저 쓰고 키 파일을 마지막에 쓴다. 중간에 멈췄으면 `git restore vault`로 되돌리고 다시 한다.
  for (const { id, html } of bundles) {
    const envelope = await Core.encryptEnvelope(nextKey, { scope, kid: next.kid, name: Core.bundleName(id) }, { type: 'page', html }, { block: Core.PAD_PAGE });
    writeAtomic(bundlePath(ctx, id), publicJson(envelope));
  }
  if (pages.length) {
    await writeList(index, scope, pages, async () => ({ kid: next.kid, key: nextKey }));
    saveIndex(ctx, index);
  }
  // 예전 키를 감싸고 있던 칸에서 이 범위를 뺀다. 코드를 알아야 새 키를 감쌀 수 있으므로 칸은 다시 만들어야 한다.
  // 공유 주소용 칸은 주소도 버린다. 새어 나간 것이 그 주소일 수 있으므로 다시 만들 때 새 주소가 나오게 한다.
  const links = loadLinks(file);
  const again = [];
  slots.slots = slots.slots.filter((slot) => {
    if (!slot.keys[scope]) return true;
    again.push(`slot add --slot ${slot.id} --scopes ${Object.keys(slot.keys).sort().join(',')}${Object.hasOwn(links, slot.id) ? ' --link' : ''}`);
    delete links[slot.id];
    delete slot.keys[scope];
    return Object.keys(slot.keys).length > 0;
  });
  if (again.length) {
    slots.rev += 1;
    saveSlots(ctx, slots);
  }
  scopes[scope] = next;
  saveKeyFile(file, scopes, links);

  say(`범위 ${scope}의 키를 바꿨습니다(키 번호 ${next.kid}). 묶음 ${bundles.length}개와 목록을 새 키로 다시 암호화했습니다.`);
  if (again.length) {
    say('이 범위를 열던 칸은 다시 만들어야 합니다(코드를 다시 넣습니다). 그때까지 이 범위는 열리지 않습니다:');
    for (const text of again) say(`  node scripts/vault_seal.mjs ${text}`);
    if (again.some((text) => text.endsWith(' --link'))) say('--link 칸은 새 공유 주소가 나옵니다. 예전 주소는 지금의 열쇠 칸으로는 열리지 않습니다.');
  }
  say('data로 봉인한 이 범위의 파일이 있으면 다시 봉인하세요(도구는 그 파일들의 자리를 모릅니다).');
  say('이미 올라간 예전 암호문은 예전 키로 계속 열립니다.');
}

async function cmdList(ctx) {
  const scopes = loadKeyFile(keyFilePath(ctx));
  const keyOf = scopeKeys(scopes);
  const index = loadIndex(ctx);
  let count = 0;
  for (const name of Object.keys(index.lists).sort()) {
    if (!scopes[name]) {
      warn(`키 파일에 없는 범위의 목록은 읽지 못합니다: ${name}`);
      continue;
    }
    for (const page of await readList(index, name, keyOf)) {
      say(`${name}\t${page.id}\t${page.title}`);
      count += 1;
    }
  }
  if (!count) say('잠긴 페이지가 없습니다.');
}

async function cmdVerify(ctx) {
  const scopes = loadKeyFile(keyFilePath(ctx));
  const keyOf = scopeKeys(scopes);
  const problems = [];
  const counts = { slots: 0, lists: 0, bundles: 0, data: 0 };

  // 열쇠 칸: 모양, 범위와 키 번호가 키 파일과 맞는지. 코드가 주어지면 그 코드로 풀리는 키가 키 파일의 것과 같은지도 본다.
  let slots = null;
  try {
    slots = loadSlots(ctx);
  } catch (error) {
    problems.push(error.message);
  }
  if (slots) {
    counts.slots = slots.slots.length;
    for (const slot of slots.slots) {
      for (const [name, entry] of Object.entries(slot.keys)) {
        if (!scopes[name]) problems.push(`칸 ${slot.id}: 키 파일에 없는 범위 ${name}`);
        else if (entry.kid !== scopes[name].kid) problems.push(`칸 ${slot.id}: 범위 ${name}의 키 번호가 키 파일과 다릅니다`);
      }
    }
    // 공유 주소용 코드가 지금의 칸을 여는지. 안 열리면 나눠 준 주소가 죽어 있다.
    for (const [slotId, code] of Object.entries(loadLinks(keyFilePath(ctx)))) {
      const slot = slots.slots.find((entry) => entry.id === slotId);
      let linkErr = null;
      const opened = slot
        ? await Core.openKeys(code, { v: Core.KEYS_VERSION, rev: slots.rev, slots: [slot] }).catch((error) => { linkErr = error; return null; })
        : null;
      if (!opened) {
        if (linkErr && linkErr.code === 'expired') {
          warn(`칸 ${slotId}: 공유 주소가 만료되었습니다 (${slot.expires}). slot remove --slot ${slotId}로 지울 수 있습니다.`);
        } else {
          problems.push(`칸 ${slotId}: 키 파일의 공유 주소용 코드로 열리지 않습니다`);
        }
      }
    }
    if (ctx.flags['with-code'] || ctx.flags['code-file'] || process.env.VAULT_CODE !== undefined) {
      const code = await readCode(ctx, { confirm: false });
      try {
        const opened = await Core.openKeys(code, slots, { extractable: true });
        for (const [name, { key }] of Object.entries(opened.keys)) {
          const raw = Core.toBase64(new Uint8Array(await crypto.subtle.exportKey('raw', key)));
          if (!scopes[name] || raw !== Core.toBase64(scopes[name].key)) problems.push(`칸 ${opened.slot}: 범위 ${name}의 키가 키 파일과 다릅니다`);
        }
        say(`코드가 여는 칸: ${opened.slot} (범위: ${Object.keys(opened.keys).sort().join(', ')})`);
      } catch (error) {
        if (error && error.code === 'expired') problems.push('주어진 코드의 칸이 만료되었습니다');
        else problems.push('주어진 코드로 열리는 칸이 없습니다');
      }
    }
  }

  const listed = new Map(); // id → 범위
  let index = null;
  try {
    index = loadIndex(ctx);
  } catch (error) {
    problems.push(error.message);
  }
  for (const name of Object.keys(index ? index.lists : {}).sort()) {
    counts.lists += 1;
    if (!scopes[name]) {
      problems.push(`목록: 키 파일에 없는 범위 ${name}`);
      continue;
    }
    try {
      for (const page of await readList(index, name, keyOf)) {
        if (listed.has(page.id)) problems.push(`목록: ${page.id}가 두 번 나옵니다`);
        listed.set(page.id, name);
      }
    } catch (error) {
      problems.push(error.message);
    }
  }

  const dir = path.join(ctx.vault, 'b');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  const seen = new Set();
  for (const fileName of files) {
    const id = fileName.endsWith('.enc.json') ? fileName.slice(0, -'.enc.json'.length) : '';
    if (!Core.ID_RE.test(id)) {
      problems.push(`묶음 폴더에 다른 파일이 있습니다: ${fileName}`);
      continue;
    }
    counts.bundles += 1;
    seen.add(id);
    try {
      const envelope = readJson(path.join(dir, fileName), '묶음');
      const { scope } = Core.readEnvelope(envelope);
      if (!scopes[scope]) throw new Error('scope');
      const { kid, key } = await keyOf(scope);
      if (envelope.kid !== kid) throw new Error('kid');
      await Core.decryptPage(key, envelope, id);
      if (listed.get(id) !== scope) problems.push(`묶음 ${id}: 목록(${scope})에 없습니다`);
    } catch {
      problems.push(`묶음 ${id}: 키 파일로 풀리지 않습니다`);
    }
  }
  for (const id of listed.keys()) if (!seen.has(id)) problems.push(`목록의 ${id}: 묶음 파일이 없습니다`);

  for (const given of ctx.words.slice(1)) {
    const name = given.replace(/^\/+/, '');
    counts.data += 1;
    try {
      Core.checkName(name);
      const envelope = readJson(path.join(ctx.repo, ...name.split('/')), '데이터 파일');
      const { scope } = Core.readEnvelope(envelope);
      const { kid, key } = await keyOf(scope);
      if (envelope.kid !== kid) throw new Error('kid');
      await Core.decryptEnvelope(key, envelope, name);
    } catch {
      problems.push(`데이터 ${name}: 키 파일로 풀리지 않습니다`);
    }
  }

  say(`열쇠 칸 ${counts.slots}개 · 목록 ${counts.lists}개 · 묶음 ${counts.bundles}개${counts.data ? ` · 데이터 ${counts.data}개` : ''} · 문제 ${problems.length}개`);
  for (const text of problems) say(`  - ${text}`);
  if (problems.length) throw new Fail('확인에 실패했습니다.');
}

const COMMANDS = { init: cmdInit, slot: cmdSlot, link: cmdLink, seal: cmdSeal, data: cmdData, remove: cmdRemove, rotate: cmdRotate, list: cmdList, verify: cmdVerify };

async function main() {
  const { flags, words } = parseArgs(process.argv.slice(2));
  if (flags.help || !words.length) {
    say(USAGE);
    return flags.help ? 0 : 2;
  }
  const command = COMMANDS[words[0]];
  if (!command) throw new Usage(`모르는 명령입니다: ${words[0]}`);
  const repo = path.resolve(flags.repo || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  if (!fs.existsSync(repo) || !fs.statSync(repo).isDirectory()) throw new Fail(`저장소 폴더가 없습니다: ${repo}`);
  await command({ flags, words, repo, vault: path.join(repo, 'vault') });
  return 0;
}

// 테스트가 함수만 가져다 쓸 때(주소 끝에 ?lib)는 명령을 실행하지 않는다.
const asLibrary = new URL(import.meta.url).searchParams.has('lib');

if (!asLibrary) main().then((status) => {
  process.exitCode = status;
}, (error) => {
  if (error instanceof Usage) {
    process.stderr.write(`${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
  } else if (error instanceof Fail) {
    process.stderr.write(`오류: ${error.message}\n`);
    process.exitCode = 1;
  } else {
    // 예상하지 못한 오류. 값이 섞여 나오지 않도록 종류만 적는다.
    process.stderr.write(`오류: 예상하지 못한 문제로 멈췄습니다 (${error && error.name ? error.name : 'Error'}).\n`);
    if (process.env.VAULT_DEBUG === '1') process.stderr.write(`${error && error.stack}\n`);
    process.exitCode = 1;
  }
});
