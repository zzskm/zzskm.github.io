import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { ASSUMPTIONS } from '../../src/model/assumptions.js';
import { about, fmt그대로, fmt만원, fmt축 } from '../../src/utils/formatting.js';

const src = new URL('../../src/', import.meta.url);
// What people can read: every source file without its comments. The frozen old model shows no text.
const files = readdirSync(src, { recursive: true }).map(f => f.replaceAll('\\', '/')).filter(f => /\.jsx?$/.test(f) && !f.startsWith('model/archive/'));
const text = f => readFileSync(new URL(f, src), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{])\/\/.*$/gm, '$1');

test('one thing has one name on the screen', () => {
  assert.ok(files.length > 60);
  // left: the word that must not appear. right: the word used instead.
  const names = { '시나리오': '계획', '저축성': '예금·현금', '투자성': '투자·퇴직연금', '최소보다 낮': '최소 생활비보다 적음', '빠듯함': '최소 생활비보다 적음' };
  for (const f of files) for (const word of Object.keys(names)) assert.ok(!text(f).includes(word), `${f}: '${word}' → '${names[word]}'`);
});
test('the share of years paid into the pension is the same number in the inputs and in the assumptions', () => {
  assert.equal(about(ASSUMPTIONS.krPolicy.npCoverageRatio), '약 70%');
  for (const f of ['components/Modal.jsx', 'features/inputs/InputPanel.jsx']) assert.match(text(f), /about\((p|ASSUMPTIONS\.krPolicy)\.npCoverageRatio\)/);
});
test('amounts below zero carry a minus sign, never a hyphen', () => {
  assert.deepEqual([fmt만원(-46900), fmt만원(-130), fmt축(-20000), fmt그대로(-1234), fmt그대로(-0.2), fmt그대로(1234)], ['−4.7억원', '−130만원', '−2억', '−1,234만원', '0만원', '1,234만원']);
});
