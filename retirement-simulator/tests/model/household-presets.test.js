import test from 'node:test';
import assert from 'node:assert/strict';
import { HOUSEHOLD_MEDIAN_2026, HOUSEHOLD_PRESETS, createHouseholdPresetInput } from '../../src/features/comparison/householdPresets.js';
import { grossToNetAnnual } from '../../src/model/taxation.js';
import { runMonteCarlo } from '../../src/model/monteCarlo.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { validateInput } from '../../src/model/validation.js';

test('all five distinct household presets cover 2026 median-income household sizes', () => {
 assert.deepEqual(HOUSEHOLD_PRESETS.map(p=>p.label),['솔로','무자녀 부부','1자녀','2자녀','3자녀']);
 assert.deepEqual(HOUSEHOLD_PRESETS.map(p=>p.size),[1,2,3,4,5]);
 assert.deepEqual(Object.values(HOUSEHOLD_MEDIAN_2026),[2564238,4199292,5359036,6494738,7556719]);
});

for (const preset of HOUSEHOLD_PRESETS) {
 test(`household preset ${preset.id} has matching dependents, benchmark annual modeled income, and finite projection`, () => {
  const input=createHouseholdPresetInput(preset.id);
  const other=createHouseholdPresetInput(preset.id);
  assert.notStrictEqual(input,other);
  assert.deepEqual(input,other);
  assert.equal(input.children.length,preset.size===1?0:preset.size-2);
  assert.equal(input.spouseEnabled,preset.size>1);
  const gross=Math.round(preset.medianMonthlyWon*12/10000),self=Math.round(gross*preset.selfShare);
  assert.equal(input.selfCurrentSalary,Math.round(grossToNetAnnual(self)));
  assert.equal(input.spouseCurrentSalary,Math.round(grossToNetAnnual(gross-self)));
  assert.ok(input.selfCurrentSalary+input.spouseCurrentSalary<gross,'take-home pay is below the before-tax benchmark');
  assert.equal(input.selfSalaryBasis,'gross');
  assert.equal(input.spouseSalaryBasis,'gross');
  assert.equal(input.allowAutoHousingConversion,false);
  assert.equal(input.mortgagePriority,'surplus');
  assert.ok(input.workingLivingCost>=50);
  assert.equal(validateInput(input).filter(w=>w.level==='error').length,0);
  const result=calculateScenario(input);
  assert.ok(result.yearlyAssetFlow.length>30);
  assert.ok(result.yearlyAssetFlow.every(y=>Object.values(y).every(v=>typeof v!=='number'||Number.isFinite(v))));
 });
}

test('invalid preset id is rejected without mutating other scenarios',()=>{
 assert.throws(()=>createHouseholdPresetInput('not-a-preset'),RangeError);
 const one=createHouseholdPresetInput('one-child');
 one.children[0].birthYear=2000;
 assert.equal(createHouseholdPresetInput('one-child').children[0].birthYear,2018);
});

test('preset living costs follow the household spending survey',()=>{
 // By hand for four people: (5088-455)/8518 of 649.47 = 353.2, minus child costs 80+50 = 223. After the children leave, two-person spending (2763-338-274)/5135 of 649.47 = 272.
 const four=HOUSEHOLD_PRESETS.find(p=>p.size===4);
 assert.deepEqual([four.living,four.bridge,four.retirement,four.maintenance],[223,272,272,35]);
 // One person: (1799-328)/3177 of 256.42 = 119, and without health (1799-328-141) = 107.
 const one=HOUSEHOLD_PRESETS.find(p=>p.size===1);
 assert.deepEqual([one.living,one.retirement],[119,107]);
});
test('more children no longer make a preset household safer',()=>{
 const rate=id=>runMonteCarlo(createHouseholdPresetInput(id),undefined,{runs:300,year:2026}).successRate;
 const one=rate('one-child'),two=rate('two-children'),three=rate('three-children');
 assert.ok(one>two&&two>three,`${one} ${two} ${three}`);
});
