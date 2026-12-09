// pages.json(첫 화면의 페이지 목록과 옛 주소 표), index.html, 404.html, archive/ 를 확인한다.
//
// 규칙
// - 공개되는 HTML 페이지는 모두 pages.json에 있다: active(첫 화면에 보임), archived(보관 묶음), hidden(보이지 않음).
// - 페이지가 아닌 HTML(NOT_PAGES)과 일부러 목록에 올리지 않는 페이지(UNLISTED_PATH_SHA256)만 빠질 수 있다.
// - 옮긴 페이지의 옛 주소는 redirects에 있고, 404.html이 새 주소로 넘긴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const isFile = (rel) => fs.existsSync(path.join(ROOT, rel)) && fs.statSync(path.join(ROOT, rel)).isFile();
const manifest = JSON.parse(read('pages.json'));

const GROUPS = ['대시보드', '도구', '여행', '게임', '만들기', '보관'];
const ARCHIVE_GROUP = '보관';
const AUDIENCES = ['shared', 'trip', 'personal'];
const STATUSES = ['active', 'archived', 'hidden'];
const SAFE_PATH = /^[A-Za-z0-9._~\/-]+$/;

// 페이지가 아닌 HTML. 목록에 올리지 않는다.
const NOT_PAGES = [
  (p) => p === 'index.html' || p === 'me/index.html' || p === '404.html', // 목록 자신과 오류 페이지
  (p) => p.startsWith('scripts/'), // 페이지를 만드는 템플릿
  (p) => p.startsWith('tests/'), // 테스트 fixture
  (p) => p.startsWith('vault/'), // 잠금 화면. index.html이 직접 연결한다
  (p) => /^retirement-(simulator|story)\/app\//.test(p), // 빌드 입력(Vite 진입 파일). 공개되는 것은 빌드한 index.html이다
];

// 목록에 올리지 않는 페이지. 잠글 예정이라 제목도 파일 이름도 공개 목록에 적지 않는다.
// 그래서 여기에도 이름 대신 경로의 SHA-256을 둔다(node -e "…createHash('sha256').update('<경로>')…"로 만든다).
const UNLISTED_PATH_SHA256 = new Set([
  '62188b7e0d3dfca5ec4d3789c7f8341a02210fc0231d2c73fb4a697f7bba4306',
]);
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

function trackedHtml() {
  const out = execFileSync('git', ['ls-files', '-z', '--', '*.html'], { cwd: ROOT, encoding: 'utf8' });
  return out.split('\0').filter(Boolean);
}

// 페이지가 불러오거나 가리키는 같은 사이트의 파일(외부 주소, 페이지 안 이동, 스크립트가 채우는 "#"은 뺀다).
function localRefs(html) {
  const refs = [];
  for (const [, attr, value] of html.matchAll(/\b(src|href)="([^"]*)"/g)) {
    if (!value || value.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')) continue;
    refs.push({ attr, value, file: value.replace(/[?#].*$/, '') });
  }
  return refs;
}

function resolveRef(pagePath, file) {
  const joined = file.startsWith('/') ? file.slice(1) : path.posix.join(path.posix.dirname(pagePath), file);
  const normal = path.posix.normalize(joined);
  if (normal === '.' || normal === './') return 'index.html';
  return normal.endsWith('/') ? `${normal}index.html` : normal;
}

test('pages.json: 형태, 묶음, 상태, 중복 없는 경로', () => {
  assert.equal(manifest.version, 1);
  assert.deepEqual(manifest.groups, GROUPS);
  assert.ok(Array.isArray(manifest.pages) && manifest.pages.length > 0);
  const seen = new Set();
  for (const page of manifest.pages) {
    assert.deepEqual(Object.keys(page).sort(), ['audience', 'group', 'path', 'status', 'summary', 'title'], `fields of ${page.path}`);
    for (const key of ['path', 'title', 'group', 'audience', 'status', 'summary']) {
      assert.equal(typeof page[key], 'string', `${key} of ${page.path}`);
      assert.ok(page[key].trim() === page[key] && page[key], `${key} of ${page.path} is empty or padded`);
    }
    assert.match(page.path, SAFE_PATH, `path ${page.path}`);
    assert.ok(page.path.endsWith('.html') && !page.path.startsWith('/') && !page.path.split('/').includes('..'), `path ${page.path}`);
    assert.ok(GROUPS.includes(page.group), `group of ${page.path}`);
    assert.ok(AUDIENCES.includes(page.audience), `audience of ${page.path}`);
    assert.ok(STATUSES.includes(page.status), `status of ${page.path}`);
    assert.equal(seen.has(page.path), false, `duplicate ${page.path}`);
    seen.add(page.path);
    // 보관은 상태, 묶음, 폴더가 함께 간다.
    const archived = page.status === 'archived';
    assert.equal(page.group === ARCHIVE_GROUP, archived, `group/status of ${page.path}`);
    assert.equal(page.path.startsWith('archive/'), archived, `folder/status of ${page.path}`);
  }
});

test('목록의 파일이 모두 있고, 공개되는 HTML이 모두 목록에 있다', () => {
  const listed = new Set(manifest.pages.map((p) => p.path));
  for (const p of listed) assert.ok(isFile(p), `pages.json lists a missing file: ${p}`);

  const tracked = trackedHtml();
  assert.ok(tracked.includes('index.html'), 'git ls-files returned no pages');
  const missing = tracked.filter((p) => !listed.has(p) && !NOT_PAGES.some((rule) => rule(p)) && !UNLISTED_PATH_SHA256.has(sha256(p)));
  assert.deepEqual(missing, [], 'HTML pages that are neither in pages.json nor excluded');

  // 일부러 뺀 페이지와 페이지가 아닌 파일은 목록에 없어야 한다.
  for (const p of listed) {
    assert.equal(UNLISTED_PATH_SHA256.has(sha256(p)), false, 'an unlisted page is in pages.json');
    assert.equal(NOT_PAGES.some((rule) => rule(p)), false, `${p} is not a page`);
  }
});

test('옛 주소 표: 옛 파일은 없고 새 주소는 목록에 있는 페이지다', () => {
  const listed = new Map(manifest.pages.map((p) => [p.path, p]));
  const entries = Object.entries(manifest.redirects);
  assert.ok(entries.length > 0);
  for (const [from, to] of entries) {
    assert.match(from, SAFE_PATH, `redirect source ${from}`);
    assert.match(to, SAFE_PATH, `redirect target ${to}`);
    assert.equal(from.startsWith('/') || to.startsWith('/'), false, 'redirect paths are relative to the site root');
    assert.equal(fs.existsSync(path.join(ROOT, from)), false, `old address still exists as a file: ${from}`);
    assert.equal(listed.has(from), false, `old address is still listed: ${from}`);
    const file = to.endsWith('/') ? `${to}index.html` : to;
    assert.ok(isFile(file), `redirect target is missing: ${to}`);
    assert.ok(listed.has(file), `redirect target is not in pages.json: ${to}`);
    assert.equal(Object.hasOwn(manifest.redirects, file) || Object.hasOwn(manifest.redirects, to), false, `redirect chain at ${to}`);
  }
});

test('보관한 페이지: noindex, 보관 표시, 자기 폴더 안의 파일만 불러온다', () => {
  const archived = manifest.pages.filter((p) => p.status === 'archived');
  assert.ok(archived.length >= 3);
  for (const page of archived) {
    assert.match(page.path, /^archive\/\d{4}\/[a-z0-9_-]+\/index\.html$/, `archive layout of ${page.path}`);
    const html = read(page.path);
    assert.match(html, /<meta name="robots" content="noindex"/, `noindex in ${page.path}`);
    assert.match(html, /class="archive-note">보관된 페이지 \(\d{4}-\d{2}-\d{2}\)/, `archive note in ${page.path}`);
    assert.equal(/serviceWorker/.test(html), false, `${page.path} must not register a service worker`);
    const folder = path.posix.dirname(page.path);
    for (const ref of localRefs(html)) {
      const target = resolveRef(page.path, ref.file);
      assert.ok(isFile(target), `${page.path} refers to a missing file: ${ref.value}`);
      // 스크립트와 스타일은 폴더 안의 사본을 쓴다. 살아 있는 페이지의 파일을 고쳐도 보관한 페이지가 변하지 않게.
      if (/\.(?:js|css)$/.test(ref.file)) assert.ok(target.startsWith(`${folder}/`), `${page.path} loads a file outside its folder: ${ref.value}`);
    }
    // 폴더 안의 스크립트도 서비스 워커를 등록하지 않는다.
    for (const name of fs.readdirSync(path.join(ROOT, folder)).filter((n) => n.endsWith('.js'))) {
      assert.equal(/serviceWorker\s*\.\s*register|\.register\(/.test(read(`${folder}/${name}`)), false, `${folder}/${name} registers a worker`);
    }
  }
});

test('개인 페이지(audience personal)는 검색에 나오지 않는다', () => {
  // 3100 퇴근 버스 페이지에만 빠져 있었다(2026-12-09 점검).
  for (const page of manifest.pages.filter((p) => p.audience === 'personal')) {
    assert.match(read(page.path), /<meta name="robots" content="noindex"/, `noindex in ${page.path}`);
  }
});

test('index.html과 me/index.html: pages.json으로 역할별 목록을 그리고 외부로 요청하지 않는다', () => {
  const html = read('index.html');
  assert.match(html, /<meta name="robots" content="noindex"/);
  assert.ok(html.includes("fetch('pages.json', { cache: 'no-cache' })"));
  assert.ok(html.includes("const AUDIENCE = 'shared'"));
  assert.equal(/api\.github\.com|https?:\/\//.test(html), false, 'index.html must not name an external address');
  assert.equal(/innerHTML|insertAdjacentHTML|document\.write/.test(html), false, 'index.html builds the list with DOM calls');
  for (const ref of localRefs(html)) {
    if (ref.value === 'vault/') continue;
    assert.ok(isFile(resolveRef('index.html', ref.file)), `index.html refers to a missing file: ${ref.value}`);
  }
  assert.ok(html.includes('<a href="vault/">'), 'link to the locked pages');
  assert.equal(html.includes('dashboard.html'), false, 'root index does not link to the personal dashboard');

  const meHtml = read('me/index.html');
  assert.match(meHtml, /<meta name="robots" content="noindex"/);
  assert.ok(meHtml.includes("fetch('../pages.json', { cache: 'no-cache' })"));
  assert.ok(meHtml.includes("const AUDIENCE = 'personal'"));
  assert.equal(/api\.github\.com|https?:\/\//.test(meHtml), false, 'me/index.html must not name an external address');
  assert.equal(/innerHTML|insertAdjacentHTML|document\.write/.test(meHtml), false, 'me/index.html builds the list with DOM calls');
  for (const ref of localRefs(meHtml)) {
    assert.ok(isFile(resolveRef('me/index.html', ref.file)), `me/index.html refers to a missing file: ${ref.value}`);
  }
  assert.ok(meHtml.includes('<a href="../dashboard.html">'), 'me/index.html links to the personal dashboard');
  assert.ok(meHtml.includes('<a href="../vault/">'), 'me/index.html links to vault');
});

// 404.html의 스크립트를 가짜 location·fetch·document로 돌려 어디로 넘기는지 본다.
async function run404({ pathname, search = '', hash = '', redirects = manifest.redirects, fetchImpl }) {
  const html = read('404.html');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 1, '404.html has one inline script');
  const elements = {};
  const replaced = [];
  const fetched = [];
  const sandbox = {
    location: { pathname, search, hash, replace: (url) => replaced.push(url) },
    document: { getElementById: (id) => (elements[id] ||= { hidden: id === 'not-found', textContent: '' }) },
    fetch: fetchImpl || (async (url, init) => {
      fetched.push({ url, init });
      return { ok: true, json: async () => ({ redirects }) };
    }),
    decodeURIComponent,
  };
  vm.runInNewContext(scripts[0], sandbox, { filename: '404.html' });
  await new Promise((resolve) => setTimeout(resolve, 10));
  return { replaced, fetched, elements };
}

test('404.html: 옛 주소는 새 주소로 넘기고 쿼리와 해시를 지킨다', async () => {
  const html = read('404.html');
  assert.match(html, /<meta name="robots" content="noindex"/);
  // 어느 깊이의 없는 주소에서도 열리므로 이 파일이 가리키는 경로는 모두 /로 시작한다.
  for (const ref of localRefs(html)) assert.ok(ref.value.startsWith('/'), `404.html uses a relative address: ${ref.value}`);
  assert.equal(/https?:\/\//.test(html), false, '404.html must not name an external address');

  const cases = [
    ['/trip_2026_dec_china.html', '?x=1', '#day2', '/archive/2026/trip_2026_dec_china/?x=1#day2'],
    ['/trip_2026_dec_china', '', '', '/archive/2026/trip_2026_dec_china/'], // Pages는 /foo로도 foo.html을 내보냈다
    ['/trip_2026_dec_china%2Ehtml', '', '', '/archive/2026/trip_2026_dec_china/'],
    ['/trip_2026_oct_danang.html', '', '', '/archive/2026/trip_2026_oct_danang/'],
    ['/devsupport_log.html', '', '', '/archive/2026/devsupport_log/'],
    ['/isms-p.html', '', '#top', '/archive/2026/isms-p/#top'],
    ['/isms-p', '', '', '/archive/2026/isms-p/'],
    ['/sinbi-roulette.html', '', '', '/archive/2026/sinbi-roulette/'],
  ];
  for (const [pathname, search, hash, expected] of cases) {
    const { replaced, fetched, elements } = await run404({ pathname, search, hash });
    assert.deepEqual(replaced, [expected], `redirect of ${pathname}`);
    assert.equal(fetched[0].url, '/pages.json');
    assert.equal(elements['not-found']?.hidden ?? true, true, 'the not-found text stays hidden while redirecting');
  }
});

test('404.html: 모르는 주소와 목록을 못 받은 때는 안내를 보여 준다', async () => {
  for (const pathname of ['/nope.html', '/archive/2026/none/', '/trip_2026_dec_china.sw.jsx', '/']) {
    const { replaced, elements } = await run404({ pathname });
    assert.deepEqual(replaced, [], `no redirect for ${pathname}`);
    assert.equal(elements['not-found'].hidden, false);
    assert.equal(elements.checking.hidden, true);
    assert.equal(elements.requested.textContent, pathname);
  }
  for (const fetchImpl of [async () => ({ ok: false, json: async () => ({}) }), async () => { throw new Error('offline'); }]) {
    const { replaced, elements } = await run404({ pathname: '/isms-p.html', fetchImpl });
    assert.deepEqual(replaced, []);
    assert.equal(elements['not-found'].hidden, false);
  }
});

test('404.html: 다른 사이트나 자기 자신으로는 넘기지 않는다', async () => {
  const hostile = {
    'a.html': 'https://example.com/',
    'b.html': 'javascript:alert(1)',
    'c.html': 'x/../../y.html',
    'd.html': 'd.html',
    'e.html': 'e',
  };
  for (const name of Object.keys(hostile)) {
    const { replaced, elements } = await run404({ pathname: `/${name}`, redirects: hostile });
    assert.deepEqual(replaced, [], `no redirect for ${name}`);
    assert.equal(elements['not-found'].hidden, false);
  }
  // "//host/"는 앞의 /를 떼어 같은 사이트의 경로로만 쓴다.
  const { replaced } = await run404({ pathname: '/f.html', redirects: { 'f.html': '//example.com/x' } });
  assert.deepEqual(replaced, ['/example.com/x']);
});
