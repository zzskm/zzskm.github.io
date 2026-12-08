// 고정 픽스처(site/vault, site/data, fixture.json)를 봉인 도구로 다시 만든다.
// 형식을 일부러 바꿨을 때만 돌린다: node tests/fixtures/vault/make_fixture.mjs
// 여기의 코드와 키는 테스트용이다. 실제 금고의 것이 아니고, 실제 금고를 여는 데 쓸 수도 없다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.join(here, '..', '..', '..', 'scripts', 'vault_seal.mjs');
const site = path.join(here, 'site');
const src = path.join(here, 'src');

const CODES = { owner: 'fixture-owner-code-not-real', family: 'fixture-family-code-not-real' };
const PAGES = [
  { id: 'fixturepage0001', scope: 'me', title: '테스트 페이지 하나', summary: '나만 보는 범위', marker: 'fixture-marker-me-0001', file: 'one/index.html', sitePath: '/one/index.html' },
  { id: 'fixturepage0002', scope: 'family', title: '테스트 페이지 둘', summary: '', marker: 'fixture-marker-family-0002', file: 'two.html', sitePath: '/two.html' },
];
const DATA = { name: 'data/sample.enc.json', file: 'sample.json' };
// 테스트가 빨리 돌도록 허용되는 가장 작은 반복 횟수를 쓴다. 실제 금고는 기본값(600000)을 쓴다.
const ITERATIONS = '100000';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-fixture-'));
const keyFile = path.join(temp, 'keys.json');

function run(args, code) {
  const env = { ...process.env, VAULT_KEYS_FILE: keyFile };
  delete env.VAULT_CODE;
  if (code) env.VAULT_CODE = code;
  const result = spawnSync(process.execPath, [tool, '--repo', site, ...args], { env, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${args.join(' ')}\n${result.stdout}${result.stderr}`);
}

try {
  for (const name of ['vault', 'data']) fs.rmSync(path.join(site, name), { recursive: true, force: true });
  run(['init', '--scopes', 'me,family']);
  run(['slot', 'add', '--slot', 'owner', '--scopes', 'me,family', '--iterations', ITERATIONS], CODES.owner);
  run(['slot', 'add', '--slot', 'family', '--scopes', 'family', '--iterations', ITERATIONS], CODES.family);
  for (const page of PAGES) {
    run(['seal', '--scope', page.scope, '--title', page.title, ...(page.summary ? ['--summary', page.summary] : []),
      '--id', page.id, '--site-path', page.sitePath, path.join(src, page.file)]);
  }
  run(['data', '--scope', 'me', '--out', DATA.name, path.join(src, DATA.file)]);
  run(['verify', DATA.name], CODES.owner);

  const fixture = {
    _comment: '잠금 테스트용 픽스처. 코드와 키는 테스트에만 쓰는 값이고 실제 금고와 관계가 없다. make_fixture.mjs가 만든다.',
    codes: CODES,
    scopes: JSON.parse(fs.readFileSync(keyFile, 'utf8')).scopes,
    pages: PAGES.map(({ id, scope, title, summary, marker }) => ({ id, scope, title, summary, marker })),
    data: { name: DATA.name, payload: JSON.parse(fs.readFileSync(path.join(src, DATA.file), 'utf8')) },
  };
  fs.writeFileSync(path.join(here, 'fixture.json'), `${JSON.stringify(fixture, null, 1)}\n`);
  process.stdout.write('픽스처를 다시 만들었습니다.\n');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
