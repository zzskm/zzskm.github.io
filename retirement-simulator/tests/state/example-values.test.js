import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { simulationKey } from '../../src/model/cache.js';
import { normalizeInput } from '../../src/state/migration.js';
import { applyInputPatch } from '../../src/state/inputUpdates.js';
import { applyWizardDraft } from '../../src/state/wizardDraft.js';
import { parseBackup, serializeBackup } from '../../src/state/backup.js';
import { SECTION_FIELDS } from '../../src/state/sections.js';
import { EXPLORE_PRESETS } from '../../src/features/comparison/presets.js';
import { HOUSEHOLD_PRESETS, createHouseholdPresetInput } from '../../src/features/comparison/householdPresets.js';
import { exampleKeys, exampleSections, householdText, isExampleHousehold } from '../../src/state/exampleValues.js';

const ALL = ['버는 돈', '쓰는 돈', '가진 돈', '집과 대출'], start = normalizeInput(KR_DEFAULTS);
test('nothing entered: the starting values and every household example are an example', () => {
  for (const input of [start, ...HOUSEHOLD_PRESETS.map(p => createHouseholdPresetInput(p.id))]) {
    assert.deepEqual(exampleSections(input), ALL); assert.ok(isExampleHousehold(input));
  }
  assert.equal(householdText(start), '40세 부부, 자녀 1명');
  assert.equal(householdText(createHouseholdPresetInput('solo')), '40세 1인 가구');
  assert.equal(householdText({ ...start, spouseEnabled: false }), '40세, 자녀 1명');   // with a child nobody lives alone
});
test('plans made to compare with the example are still an example', () => {
  for (const p of EXPLORE_PRESETS.filter(p => p.id !== 'savings')) for (const { patch } of p.generate(start)) assert.ok(isExampleHousehold(normalizeInput({ ...start, ...patch })), p.id);
  assert.ok(isExampleHousehold(normalizeInput({ ...start, currentAge: 41, asOfYear: start.asOfYear + 1 })));   // a year later
});
test('a group stops being an example once one of its values is typed in, also through the setup', () => {
  const typed = applyInputPatch(start, { savingsBalance: 4000 });
  assert.deepEqual(exampleSections(typed), ['버는 돈', '쓰는 돈', '집과 대출']); assert.equal(isExampleHousehold(typed), false);
  const setup = applyWizardDraft(createHouseholdPresetInput('couple'), { ...createHouseholdPresetInput('couple'), selfCurrentSalary: 5000, workingLivingCost: 250 }, ['selfCurrentSalary', 'workingLivingCost']);
  assert.deepEqual(exampleSections(setup), ['가진 돈', '집과 대출']);
  assert.equal(isExampleHousehold(applyInputPatch(start, { currentAge: 45 })), false);
  assert.deepEqual(exampleSections(applyInputPatch(typed, { savingsBalance: 4000 }, { source: 'default' })), ALL);
});
test('older plans without sources are only an example where the values are', () => {
  const { _sources, ...old } = start;
  assert.deepEqual(exampleSections(normalizeInput({ ...old, selfCurrentSalary: 6000, workingLivingCost: 350, savingsBalance: 9000, housePrice: 80000 })), []);
});
test('a plan saved from an older household example is still an example, except where values were typed in', () => {
  const old = applyInputPatch({ ...createHouseholdPresetInput('solo'), selfCurrentSalary: 3077, selfSalaryBasis: 'net', workingLivingCost: 150, bridgeLivingCost: 155, retirementLivingCost: 135 }, { retireAge: 47 });
  assert.deepEqual(exampleSections(old), ALL);
  assert.deepEqual(exampleSections(applyInputPatch(old, { selfCurrentSalary: 5000 })), ['쓰는 돈', '가진 돈', '집과 대출']);
});
test('values can be confirmed without changing them, the result or the stored format', () => {
  const confirmed = applyInputPatch(start, Object.fromEntries(exampleKeys(ALL).map(k => [k, start[k]])), { source: 'checked' });
  assert.deepEqual(exampleSections(confirmed), []); assert.equal(simulationKey(confirmed), simulationKey(start)); assert.equal(confirmed.balanceMonth, start.balanceMonth);
  const [back] = parseBackup(serializeBackup([{ id: 'a', name: '계획', color: '#2563eb', input: confirmed }], 'a')).scenarios;
  assert.deepEqual(exampleSections(back.input), []);
});
test('the groups are the ones on the input screen', () => {
  for (const title of ALL) for (const key of exampleKeys([title])) assert.ok(SECTION_FIELDS[title].includes(key), key);
});
