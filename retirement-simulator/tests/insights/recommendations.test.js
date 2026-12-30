import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { normalizeInput } from '../../src/state/migration.js';
import { buildCandidates } from '../../src/insights/candidates.js';
import { findInsights } from '../../src/insights/recommendations.js';
import { analyzeRisk } from '../../src/insights/analyzer.js';
import { exploreTargets } from '../../src/insights/targets.js';
import { runMonteCarlo } from '../../src/model/monteCarlo.js';
import { createHouseholdPresetInput } from '../../src/features/comparison/householdPresets.js';
test('exclude irrelevant housing spouse and bridge candidates',()=>{
 const i=normalizeInput({...KR_DEFAULTS,housingMode:'monthly_rent',spouseEnabled:false,retireAge:70,selfCurrentSalary:0});
 const c=buildCandidates(i);assert.ok(!c.some(x=>['housing','spouse','bridge','retirement'].includes(x.group)));
 assert.ok(c.every(x=>Object.entries(x.patch).some(([k,v])=>v!==i[k])));
});
test('recommendations are serializable, nonmutating and match applied model',()=>{
 const i=normalizeInput({...KR_DEFAULTS,investmentBalance:0,savingsBalance:0,retireAge:50});const original=JSON.stringify(i);
 const r=findInsights(i,20);assert.ok(r.tested>5);assert.equal(JSON.stringify(i),original);assert.deepEqual(JSON.parse(JSON.stringify(r)),r);
 for(const c of r.items){const result=calculateScenario(normalizeInput({...i,...c.patch}));assert.equal(c.depletionTo,result.depletionAge);assert.ok(c.uncertainty>=2);}
});
test('a suggestion says in a short line the values it leads to',()=>{
 for(const [mode,patch] of [['improve',{}],['relax',{}],['improve',{bridgeLivingCost:200,retirementLivingCost:200,hasMortgage:false}]]){
  const input=normalizeInput({...KR_DEFAULTS,...patch}),all=buildCandidates(input,mode);assert.ok(all.length>3);
  for(const c of all){
   assert.ok(c.why.length<=60,c.why);
   if(['retirement','spouse','spending','saving'].includes(c.group))for(const value of Object.values(c.patch))assert.ok(c.why.includes(value.toLocaleString()),`${c.label}: ${c.why}`);
  }
 }
});
test('a suggestion never names a stage that the person does not have',()=>{
 const why=(patch,mode)=>buildCandidates(normalizeInput({...KR_DEFAULTS,spouseEnabled:false,children:[],...patch}),mode).filter(c=>c.group==='spending').map(c=>c.why);
 for(const patch of [{currentAge:76,retireAge:62,retirementLivingCost:260},{retireAge:66,selfPensionStartAge:65}]){   // the pension is already paid, or starts before work ends
  assert.equal(why(patch,'improve').length,4);for(const text of why(patch,'improve'))assert.match(text,/^월 [\d,]+만원으로 줄입니다\.$/);
  assert.equal(why(patch,'relax').length,3);for(const text of why(patch,'relax'))assert.match(text,/^월 [\d,]+만원에서 [\d,]+만원으로 늘립니다\.$/);
 }
 for(const text of why({},'improve'))assert.match(text,/^연금 받기 전 월 [\d,]+만원, 받는 동안 [\d,]+만원으로 줄입니다\.$/);
});
test('target candidates match deterministic calculation and risk cashflows',()=>{
 const i=normalizeInput(KR_DEFAULTS),r=calculateScenario(i),targets=exploreTargets(i),risk=analyzeRisk(i,r);
 assert.equal(risk.bridgeShortfall,r.bridgeShortfall);assert.equal(targets.longevity.endAge,r.simEndAge+5);
 for(const patch of Object.values(targets.patches))if(patch)assert.equal(calculateScenario(normalizeInput({...i,...patch})).depletionAge,null);
});
test('when five more years of work are not enough, the earliest retirement age that is enough is offered',()=>{
 const early=normalizeInput({...createHouseholdPresetInput('solo'),retireAge:47}),lasts=age=>calculateScenario(normalizeInput({...early,retireAge:age})).depletionAge===null;
 assert.equal(lasts(52),false);
 const items=findInsights(early,runMonteCarlo(early).successRate).items,later=items.find(i=>i.group==='retirement'),age=later.patch.retireAge;
 assert.ok(age>52&&age<=70);assert.equal(later.depletionTo,null);assert.equal(lasts(age),true);assert.equal(lasts(age-1),false);
 assert.match(later.label,new RegExp(`퇴직 ${age-47}년 늦추기`));
 // work after retirement is not added to it when no such years are left
 const both=items.find(i=>i.group==='combined');if(both&&age>=65)assert.equal('postRetireSideIncome' in both.patch,false);
});
