import test from 'node:test';
import assert from 'node:assert/strict';
import { changedName, followName, planWord, reworkName, uniqueName, withInput } from '../../src/state/planName.js';
import { buildCandidates } from '../../src/insights/candidates.js';
import { EXPLORE_PRESETS } from '../../src/features/comparison/presets.js';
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
test('a plan made from a suggestion or a group is named after its values, not after the step that made it', () => {
  const made = [...['improve', 'relax'].flatMap(mode => buildCandidates(base, mode)), ...EXPLORE_PRESETS.flatMap(p => p.generate(base))].map(({ patch }) => changedName(base, patch, '이름 없음'));
  for (const name of ['퇴직 65세', '퇴직 57세', '노후 생활비 월 160만원', '노후 생활비 월 250만원', '지금 생활비 월 170만원', '65세까지 월 70만원', '배우자 퇴직 61세', '60세에 집값 40% 집으로', '65세부터 주택연금', '시장 충격 경미', '시장 충격 중간', '시장 충격 2008']) assert.ok(made.includes(name), name);
  assert.deepEqual(made.filter(name => /이름 없음|늦추|앞당기|줄이|늘리|시나리오|[−+-]\d/.test(name)), []);
  assert.equal(changedName(base, { retireAge: 65, downsizeEnabled: true, downsizeAge: 60, downsizeRatio: .4 }), '퇴직 65세 + 60세에 집값 40% 집으로');
  assert.equal(changedName(base, { retireAge: base.retireAge }, '97세까지 살면'), '97세까지 살면');
});
test('those names follow the values too, each part of a pair on its own', () => {
  const change = (patch, edit) => rename(changedName(base, patch), edit, { ...base, ...patch });
  assert.equal(change({ retirementLivingCost: 160 }, { retirementLivingCost: 180 }), '노후 생활비 월 180만원');
  assert.equal(change({ stressTest: 'severe', projectionStress: true }, { projectionStress: false }), '시장 충격 없음');
  const pair = { retireAge: 65, downsizeEnabled: true, downsizeAge: 60, downsizeRatio: .4 };
  assert.equal(change(pair, { retireAge: 63 }), '퇴직 63세 + 60세에 집값 40% 집으로');
  assert.equal(change(pair, { downsizeRatio: .6 }), '퇴직 65세 + 60세에 집값 60% 집으로');
  assert.equal(change(pair, { savingsBalance: 1 }), changedName(base, pair));
});
test('a name that already has a number gets the next one, not a second', () => {
  const plans = ['퇴직 60세', '퇴직 60세 (2)'].map(name => ({ name })), add = name => { const next = uniqueName(name, plans); plans.push({ name: next }); return next; };
  assert.deepEqual(['퇴직 60세', '퇴직 60세 (2)'].map(add), ['퇴직 60세 (3)', '퇴직 60세 (4)']);   // the same backup imported again
  assert.equal(rename('퇴직 60세 (4)', { retireAge: 63 }), '퇴직 63세');
  assert.equal(uniqueName('내 계획 (2026)', [{ name: '내 계획 (2026)' }]), '내 계획 (2026) (2)');   // a year is not one of our numbers
});
test('two plans never get the same name on their own', () => {
  const plans = [{ id: 'a', name: '퇴직 60세', input: base }, { id: 'b', name: '퇴직 63세', input: { ...base, retireAge: 63 } }];
  assert.equal(uniqueName('퇴직 65세', plans), '퇴직 65세');
  assert.equal(uniqueName('퇴직 60세', plans), '퇴직 60세 (2)');
  assert.equal(uniqueName('퇴직 60세', [...plans, { name: '퇴직 60세 (2)' }]), '퇴직 60세 (3)');
  assert.equal(withInput(plans[0], { ...base, retireAge: 63 }, plans).name, '퇴직 63세 (2)');
  assert.equal(withInput({ ...plans[0], name: '퇴직 63세 (2)', input: plans[1].input }, { ...base, retireAge: 64 }, plans).name, '퇴직 64세');
  assert.equal(withInput(plans[0], { ...base, savingsBalance: 1 }, plans).name, '퇴직 60세');
});
