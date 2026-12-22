import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS, UI_RANGES } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { runScenarioBand } from '../../src/model/scenarios.js';
import { runMonteCarlo } from '../../src/model/monteCarlo.js';
import { validateInput } from '../../src/model/validation.js';
import { isAlreadyRetired, retirementStartAge, severancePatch } from '../../src/model/effectiveInput.js';
import { buildCandidates } from '../../src/insights/candidates.js';
import { exploreTargets } from '../../src/insights/targets.js';
import { availableExplorePresets } from '../../src/features/comparison/presets.js';
import { wizardErrors } from '../../src/state/wizardDraft.js';
import { parseBackup } from '../../src/state/backup.js';

const plan=patch=>normalizeInput({...KR_DEFAULTS,spouseEnabled:false,children:[],savingsBalance:20000,investmentBalance:20000,selfNpInputMode:'manual',selfNpManualMonthly:120,...patch});
const cases={same:{currentAge:62,retireAge:62},past:{currentAge:62,retireAge:58},pensioner:{currentAge:68,retireAge:60,selfPensionStartAge:63},oldest:{currentAge:85,retireAge:60,selfPensionStartAge:62,selfLifeExpectancy:95}};

for(const [name,patch] of Object.entries(cases)){
 test(`already retired (${name}): calculates from today's assets without errors`,()=>{
  const input=plan(patch),r=calculateScenario(input);
  assert.equal(isAlreadyRetired(input),true);assert.equal(retirementStartAge(input),patch.currentAge);
  assert.equal(validateInput(input).some(w=>w.level==='error'),false);
  assert.equal(r.totalAssetsAtRetirement,40000);
  assert.equal(r.bridgeYears,Math.max(0,input.selfPensionStartAge-patch.currentAge));
  assert.ok(r.yearlyAssetFlow.every(y=>y.phase!=='work'&&y.selfSalaryMonthly===0));
  assert.deepEqual([0,1,2,3].flatMap(step=>Object.keys(wizardErrors(input,step))),[]);
  assert.deepEqual(parseBackup(JSON.stringify({scenarios:[{name:'은퇴',input}]})).scenarios[0].input,input);
 });
 test(`already retired (${name}): shocks start now and past retirement is not suggested`,()=>{
  const input=plan({...patch,stressTest:'2008'}),band=runScenarioBand(input),now=patch.currentAge;
  const invested=r=>r.yearlyAssetFlow.find(y=>y.age===now).financialInvestments;
  assert.ok(invested(band.sequenceShock)<invested(band.mid));
  assert.deepEqual(calculateScenario({...input,projectionStress:true}),band.sequenceShock);
  for(const mode of ['improve','relax'])assert.equal(buildCandidates({...input,selfCurrentSalary:5000},mode).some(c=>c.group==='retirement'||c.group==='saving'),false);
  const targets=exploreTargets(input);
  assert.equal(targets.alreadyRetired,true);assert.equal(targets.patches.retirement,null);assert.equal(targets.patches.saving,null);
  assert.deepEqual(availableExplorePresets(input).map(p=>p.id),['living-cost','stress']);
 });
}
test('money received at retirement is already part of the balance',()=>{
 const none=calculateScenario(plan({...cases.past,...severancePatch('none')}));
 for(const mode of ['lump','dc'])assert.deepEqual(calculateScenario(plan({...cases.past,...severancePatch(mode)})),none);
});
test('the investment target of a retired household is money needed now',()=>{
 const input=plan({...cases.past,savingsBalance:1000,investmentBalance:1000}),target=exploreTargets(input).readinessInvestmentTarget;
 assert.ok(target.additionalAtRetirement>0);assert.equal(target.targetAtRetirement,2000+target.additionalAtRetirement);
 assert.equal(calculateScenario({...input,investmentBalance:1000+target.additionalAtRetirement}).depletionAge,null);
});
test('the 4% rule is fixed from today for a retired household',()=>{
 const input=plan({...cases.past,withdrawalStrategy:'4pct',hasMortgage:false,savingsBalance:0,investmentBalance:40000,bridgeLivingCost:50,retirementLivingCost:50});
 // Savings are spent first, so the rule only shows when the withdrawal has to come from investments.
 const first=calculateScenario(input).yearlyAssetFlow[0],bucket=calculateScenario({...input,withdrawalStrategy:'bucket'}).yearlyAssetFlow[0];
 assert.equal(first.financialAssets,bucket.financialAssets);assert.ok(first.financialSavings>bucket.financialSavings);
});
test('a side job is suggested only before the pension, and a retired spouse is not told to work longer',()=>{
 assert.equal(buildCandidates(plan(cases.past)).some(c=>c.group==='bridge'),true);
 assert.equal(buildCandidates(plan(cases.pensioner)).some(c=>c.group==='bridge'),false);
 const couple=plan({currentAge:50,retireAge:60,spouseEnabled:true,spouseCurrentAge:60,spouseRetireAge:58,spouseCurrentSalary:3000});
 assert.equal(buildCandidates(couple).some(c=>c.group==='spouse'),false);
 assert.deepEqual(wizardErrors(couple,1),{});
});
test('retirement comparisons never move into the past',()=>{
 const near=normalizeInput({...KR_DEFAULTS,currentAge:58});
 assert.deepEqual(availableExplorePresets(near).find(p=>p.id==='retire-age').generate(near).map(g=>g.patch.retireAge),[63,65]);
 const base=normalizeInput(KR_DEFAULTS);
 assert.deepEqual(availableExplorePresets(base).find(p=>p.id==='retire-age').generate(base).map(g=>g.patch.retireAge),[57,63,65]);
});
test('age limits agree and an unusable lifespan never breaks the projection',()=>{
 assert.equal(UI_RANGES.currentAge.max,85);assert.equal(UI_RANGES.spouseCurrentAge.max,85);
 // Typed values may go higher so that a plan which grows older each year stays editable and importable.
 const older=plan({currentAge:90,retireAge:60,selfLifeExpectancy:100});
 assert.deepEqual(wizardErrors(older,0),{});assert.equal(parseBackup(JSON.stringify({scenarios:[{input:older}]})).scenarios[0].input.currentAge,90);
 assert.ok(wizardErrors(plan({currentAge:101,selfLifeExpectancy:105}),0).currentAge);
 const over=plan({currentAge:80,retireAge:60,selfLifeExpectancy:75});
 assert.ok(validateInput(over).some(w=>w.key==='life_exp'&&w.level==='error'));assert.ok(wizardErrors(over,0).currentAge);
 assert.equal(calculateScenario(over).yearlyAssetFlow.length,1);assert.ok(runMonteCarlo(over,undefined,{runs:3}));
});
