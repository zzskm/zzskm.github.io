import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { serviceYearsAtRetirement, severanceMode, severancePatch } from '../../src/model/effectiveInput.js';
import { rollForwardAges } from '../../src/state/planYear.js';
import { parseBackup } from '../../src/state/backup.js';
const legacy=createRequire(import.meta.url)('../fixtures/legacy-model.cjs');
const plan=patch=>normalizeInput({...KR_DEFAULTS,...patch});
const atRetirement=patch=>calculateScenario(plan(patch)).totalAssetsAtRetirement;

test('one severance choice applies at a time',()=>{
 const dc=atRetirement(severancePatch('dc')),lump=atRetirement(severancePatch('lump')),none=atRetirement(severancePatch('none'));
 assert.equal(dc,calculateScenario(plan({})).totalAssetsAtRetirement);
 assert.ok(none<lump&&none<dc);
 // Final monthly salary times the years already served plus the years left, after 6.6% tax.
 const input=plan({}),real=(1+input.salaryGrowthRate/100)/(1+input.inflationRate/100);
 const years=input.retireAge-input.currentAge,gross=legacy.netToGrossAnnual(input.selfCurrentSalary)*Math.pow(real,years)/12*(input.serviceYears+years);
 assert.ok(Math.abs(lump-none-gross*(1-0.066))<=1);
});
test('older plans map to DC or the lump sum and keep reading in older screens',()=>{
 for(const [stored,mode] of [[false,'dc'],[true,'lump'],[undefined,'dc']]){
  const {dcContributionEnabled:_,...old}=KR_DEFAULTS;
  const input=parseBackup(JSON.stringify({scenarios:[{name:'예전',input:{...old,includeSeveranceLumpSum:stored}}]})).scenarios[0].input;
  assert.equal(severanceMode(input),mode);
 }
 for(const mode of ['dc','lump','none']){
  const input=plan(severancePatch(mode));
  assert.equal(severanceMode(input),mode);
  assert.equal(legacy.normalizeInput(input).includeSeveranceLumpSum,mode==='lump');
  assert.ok(legacy.calculateScenario(legacy.normalizeInput(input)).yearlyAssetFlow.length>0);
 }
 assert.equal(severanceMode(plan({includeSeveranceLumpSum:true})),'lump');
});
test('severance follows the entered years at the present job and keeps up with the calendar',()=>{
 const lump=serviceYears=>atRetirement({...severancePatch('lump'),serviceYears}),none=atRetirement(severancePatch('none'));
 // 20 years left until retirement: 30 years of severance is one and a half times 20 years.
 assert.ok(Math.abs((lump(10)-none)/(lump(0)-none)-1.5)<0.001);
 const saved=plan({...severancePatch('lump'),serviceYears:10}),{input}=rollForwardAges(saved,saved.asOfYear+2);
 assert.equal(input.serviceYears,12);assert.equal(serviceYearsAtRetirement(input),serviceYearsAtRetirement(saved));
 const {serviceYears:_,...old}=saved;assert.equal('serviceYears' in rollForwardAges(old,saved.asOfYear+2).input,false);
 assert.equal(rollForwardAges({...saved,serviceYears:45},saved.asOfYear+2).input.serviceYears,45);
});
