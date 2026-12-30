import test from 'node:test';
import assert from 'node:assert/strict';
import { followName, planWord, reworkName, withInput } from '../../src/state/planName.js';
import { applyInputPatch } from '../../src/state/inputUpdates.js';
import { normalizeInput } from '../../src/state/migration.js';
import { KR_DEFAULTS } from '../../src/model/defaults.js';

const base = normalizeInput({ ...KR_DEFAULTS, retireAge: 60, postRetireSideIncome: 20, postRetireWorkUntilAge: 65 });
const rename = (name, patch, from = base) => followName(name, from, applyInputPatch(from, patch));

test('a plan made from the work card keeps its name in step with its values', () => {
  const name = reworkName({ end: 65, income: 20 });
  assert.equal(name, '65세까지 월 20만원');
  assert.equal(rename(name, { postRetireSideIncome: 150 }), '65세까지 월 150만원');
  assert.equal(rename(name, { postRetireWorkUntilAge: 70 }), '70세까지 월 20만원');
  assert.equal(rename(name, { retireAge: 55 }), '55세 퇴직 · 65세까지 월 20만원');
  assert.equal(rename('55세 퇴직 · 65세까지 월 20만원', { postRetireSideIncome: 30 }, { ...base, retireAge: 55 }), '55세 퇴직 · 65세까지 월 30만원');
});
test('an unset work age follows the pension age in the name too', () => {
  const from = { ...base, postRetireWorkUntilAge: null, selfPensionStartAge: 65 };
  assert.equal(rename('65세까지 월 20만원', { selfPensionStartAge: 67 }, from), '67세까지 월 20만원');
});
test('names stay when nothing in them changed or when the user wrote them', () => {
  assert.equal(rename('65세까지 월 20만원', { savingsBalance: 1 }), '65세까지 월 20만원');
  for (const name of ['내 계획', '65세까지 월 20만원 복사', '재취업 65세까지 월 20만원', '퇴직 60세 복사'])
    assert.equal(rename(name, { retireAge: 55, postRetireSideIncome: 150 }), name);
});
test('messages name a plan without saying plan twice', () => {
  assert.equal(planWord('퇴직 60세'), '‘퇴직 60세’ 계획');
  assert.equal(planWord('우리 집 계획'), '‘우리 집 계획’');
});
test('retirement-age names follow only the retirement age', () => {
  assert.equal(rename('퇴직 60세', { retireAge: 63 }), '퇴직 63세');
  assert.equal(rename('퇴직 60세', { postRetireSideIncome: 150 }), '퇴직 60세');
  assert.equal(withInput({ id: 'a', name: '퇴직 60세', input: base }, { ...base, retireAge: 58 }).name, '퇴직 58세');
});
