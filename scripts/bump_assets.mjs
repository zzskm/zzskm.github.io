// 자산 버전(?v=)을 파일 내용으로 만든다. 손으로 고치지 않는다.
//
//   node scripts/bump_assets.mjs          맞는 값을 모두 써 넣는다
//   node scripts/bump_assets.mjs --check  쓰지 않는다. 어긋난 파일이 있으면 실패한다(CI)
//   node scripts/bump_assets.mjs --list   버전에 들어가거나 버전이 적히는 파일을 늘어놓는다
//
// 버전은 셋이다.
// - 잠금 모듈: vault/의 네 파일로 만들어, 그 파일을 부르는 세 화면에 같은 값을 쓴다.
// - 체중 페이지: sw.js의 SHELL_ASSETS에 있는 파일과 sw.js로 만든다. index.html에 잠금 버전이 적히므로 잠금 버전을 먼저 정한다.
// - 메모 페이지(me/dose/): 자기 파일과 체중 페이지에서 빌려 쓰는 파일로 만든다. 체중 페이지의 버전을 쓰면 화면 파일 하나만 바뀌어도 함께 바뀐다.
// 글자 파일은 줄바꿈을 LF로 맞춰 읽는다(Windows의 작업 파일은 CRLF, CI는 LF). 아이콘 같은 이진 파일은 그대로 읽는다.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LOCK_FILES = ['vault/vault-core.js', 'vault/vault.js', 'vault/page.js', 'vault/vault.css'];
const LOCK_PAGES = ['vault/index.html', 'dashboard.html', 'garmin-weight/index.html', 'me/dose/index.html'];
const APP = 'garmin-weight';
const DOSE_PAGE = 'me/dose/index.html';
const DOSE_FILES = [
  'me/dose/style.css', 'me/dose/dose-entry.js',
  ...['tokens.css', 'app.helpers.js', 'dose-trend.js', 'private-log.js'].map((name) => `${APP}/${name}`),
];
const TEXT_TYPES = new Set(['.js', '.css', '.html', '.svg', '.json', '.webmanifest']);

const LOCK_REF = /((?:vault-core\.js|vault\.js|page\.js|vault\.css)\?v=)[0-9a-z]*/g;
// 체중 페이지의 자기 자산은 "./…?v="로 적는다. "../vault/…"는 잠금 버전이라 여기에 걸리지 않는다.
const APP_REF = /(["']\.\/[^"'?]+\?v=)[0-9a-z]*/g;
// 메모 페이지에서 잠금 모듈이 아닌 자기 자산: "./…?v="와 "../../garmin-weight/…?v=".
const DOSE_REF = /(["'](?:\.\/|\.\.\/\.\.\/garmin-weight\/)[^"'?]+\?v=)[0-9a-z]*/g;
const SW_VERSION = /(const ASSET_VERSION = ')[0-9a-z]*(')/;

// 버전이 적히는 체중 페이지 파일과, 그 자리를 채우는 방법. 값을 만들 때는 그 자리를 비우고 읽는다.
const APP_VERSIONED = {
  [`${APP}/index.html`]: (text, version) => text.replace(APP_REF, `$1${version}`),
  [`${APP}/manifest.webmanifest`]: (text, version) => text.replace(APP_REF, `$1${version}`),
  [`${APP}/sw.js`]: (text, version) => text.replace(SW_VERSION, `$1${version}$2`),
};

// sw.js의 셸 목록. 목록에 자산을 더하면 저절로 버전에 들어간다.
function shellFiles(swText) {
  const list = swText.match(/const SHELL_ASSETS = \[([\s\S]*?)\];/);
  if (!list) throw new Error('garmin-weight/sw.js: SHELL_ASSETS not found');
  const names = [...list[1].matchAll(/`\.\/([^`?]+)\?v=\$\{ASSET_VERSION\}`/g)].map((match) => match[1]);
  if (!names.length) throw new Error('garmin-weight/sw.js: SHELL_ASSETS has no versioned files');
  return [...new Set(['index.html', 'sw.js', ...names])].sort().map((name) => `${APP}/${name}`);
}

function hashOf(files, read) {
  const hash = createHash('sha256');
  for (const file of files) {
    const content = read(file);
    // 이름과 길이를 함께 넣어, 파일 사이에서 내용이 옮겨 가도 값이 달라지게 한다.
    hash.update(`${file}\0${content.length}\0`);
    hash.update(content);
  }
  return hash.digest('hex').slice(0, 10);
}

// { lockVersion, appVersion, doseVersion, inputs, outputs(파일 → 맞는 내용), stale(어긋난 파일) }
export function plan(root) {
  const raw = (file) => readFileSync(join(root, file));
  const outputs = new Map();
  const current = (file) => outputs.get(file) ?? raw(file).toString('utf8');
  const normalized = (file) => (TEXT_TYPES.has(extname(file))
    ? Buffer.from(current(file).replace(/\r\n/g, '\n'), 'utf8')
    : raw(file));

  const lockVersion = hashOf(LOCK_FILES, normalized);
  for (const file of LOCK_PAGES) {
    const text = current(file);
    if (!text.match(LOCK_REF)) throw new Error(`${file}: no lock module version to write`);
    outputs.set(file, text.replace(LOCK_REF, `$1${lockVersion}`));
  }

  const shell = shellFiles(current(`${APP}/sw.js`));
  const appVersion = hashOf(shell, (file) => {
    const blank = APP_VERSIONED[file];
    if (!blank) return normalized(file);
    return Buffer.from(blank(current(file), '').replace(/\r\n/g, '\n'), 'utf8');
  });
  for (const [file, fill] of Object.entries(APP_VERSIONED)) {
    const text = current(file);
    if (file.endsWith('sw.js') && !SW_VERSION.test(text)) throw new Error(`${file}: ASSET_VERSION not found`);
    outputs.set(file, fill(text, appVersion));
  }

  const doseVersion = hashOf(DOSE_FILES, normalized);
  const dosePage = current(DOSE_PAGE);
  if ((dosePage.match(DOSE_REF) || []).length !== DOSE_FILES.length) throw new Error(`${DOSE_PAGE}: every asset needs a ?v=`);
  outputs.set(DOSE_PAGE, dosePage.replace(DOSE_REF, `$1${doseVersion}`));

  const stale = [...outputs].filter(([file, text]) => text !== raw(file).toString('utf8')).map(([file]) => file);
  const inputs = [...new Set([...LOCK_FILES, ...shell, ...LOCK_PAGES, ...DOSE_FILES])].sort();
  return { lockVersion, appVersion, doseVersion, inputs, outputs, stale };
}

export function write(root) {
  const result = plan(root);
  for (const file of result.stale) writeFileSync(join(root, file), result.outputs.get(file));
  return result;
}

function main(args) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const [mode, ...rest] = args;
  if (rest.length || (mode !== undefined && mode !== '--check' && mode !== '--list')) {
    console.error('usage: node scripts/bump_assets.mjs [--check | --list]');
    return 2;
  }
  if (mode === '--list') {
    console.log(plan(root).inputs.join('\n'));
    return 0;
  }
  if (mode === '--check') {
    const { stale, lockVersion, appVersion, doseVersion } = plan(root);
    if (!stale.length) {
      console.log(`asset versions are up to date (lock ${lockVersion}, garmin-weight ${appVersion}, me/dose ${doseVersion})`);
      return 0;
    }
    const message = `asset versions are out of date in ${stale.join(', ')}. Run: node scripts/bump_assets.mjs`;
    console.error(process.env.GITHUB_ACTIONS ? `::error::${message}` : message);
    return 1;
  }
  const { stale, lockVersion, appVersion, doseVersion } = write(root);
  console.log(`lock ${lockVersion}, garmin-weight ${appVersion}, me/dose ${doseVersion}; ${stale.length ? `updated ${stale.join(', ')}` : 'nothing to change'}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
