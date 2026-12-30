import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { CURRENT_YEAR } from '../../src/model/assumptions.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { runMonteCarlo } from '../../src/model/monteCarlo.js';
import { computeAnalysis } from '../../src/features/analysis/computeAnalysis.js';
import { buildConclusion, chanceHelp, chanceScope, horizonText, monthlyGap, retiredText, statusText } from '../../src/insights/conclusion.js';
import { livingStandard } from '../../src/insights/livingStandard.js';
import { TERMS } from '../../src/insights/terms.js';
import { pickAdjustments, adjustmentOutcome } from '../../src/insights/adjustments.js';

const plan=patch=>normalizeInput({...KR_DEFAULTS,children:[{id:'c',birthYear:CURRENT_YEAR-8}],...patch});
const conclude=input=>buildConclusion(input,calculateScenario(input));
const rent={housingMode:'monthly_rent',deposit:3000,monthlyRent:70,hasMortgage:false};
const once={retireAge:53,housePrice:60000,downsizeEnabled:true,downsizeAge:65,downsizeRatio:.3,medicalCostMultiplier:.5};
const retired={currentAge:62,retireAge:58,spouseEnabled:false,children:[]};
const cutBy=(input,n)=>calculateScenario({...input,bridgeLivingCost:Math.max(0,input.bridgeLivingCost-n),retirementLivingCost:Math.max(0,input.retirementLivingCost-n)});

test('nothing missing at a fixed return: the headline and the colour both follow the success rate',()=>{
 const input=plan({}),r=calculateScenario(input),end=r.simEndAge,at=rate=>buildConclusion(input,r,rate);
 assert.equal(r.depletionAge,null);assert.equal(at(57).gap,0);assert.equal(statusText(r),'부족 없음');
 for(const [rates,tone,headline] of [
  [[0,57,74],'red',`${end}세 전에 돈이 모자랄 위험이 큽니다`],
  [[75,89],'amber',`${end}세까지 버틸 수 있지만 여유가 적습니다`],
  [[90,100],'emerald',`${end}세까지 버틸 가능성이 높습니다`],
 ])for(const rate of rates){assert.deepEqual([at(rate).tone,at(rate).headline],[tone,headline]);assert.match(at(rate).fixed.title,/원 남음$/);assert.doesNotMatch(at(rate).fixed.text,/\d+세/);}   // the headline has the age already
});
test('without a success rate nothing looks fine: the headline names its condition and has no colour',()=>{
 const input=plan({}),r=calculateScenario(input),c=conclude(input);
 assert.equal(c.headline,`수익률이 일정하면 ${r.simEndAge}세까지 버팁니다`);assert.equal(c.tone,null);
});
test('the rate says what is varied, and the rest is behind the ?',()=>{
 const input=plan({}),mc=runMonteCarlo(input);assert.ok(mc.successRate<100);
 for(const rate of [null,0,57,99]){assert.match(chanceScope(input,rate),/^투자 수익률만 해마다 바꿔 보고 끝까지 버틴 비율입니다\./);assert.doesNotMatch(chanceScope(input,rate),/보장/);}
 assert.match(chanceScope(input,100),/100%라도 미래를 보장하지는 않습니다\.$/);   // the one rate that looks like a promise
 assert.match(chanceHelp(mc),new RegExp(`수명, 물가, 소득, 간병은 넣은 값대로 고정.*미래를 보장하는 숫자는 아닙니다.*보통 ${mc.medianDepletionAge}세부터`));
 for(const none of [null,{successRate:100,medianDepletionAge:null}])assert.doesNotMatch(chanceHelp(none),/세부터/);
});
test('the help about a fixed return names every way in which the home is used',()=>{
 for(const way of ['집 축소','주택연금','월세로 옮기기'])assert.ok(TERMS.fixed.includes(way),way);
});
test('the last age is explained when the headline names it and it is not the age entered',()=>{
 const at=patch=>{const input=plan(patch);return horizonText(input,calculateScenario(input));};
 assert.equal(at({}),'배우자가 90세가 되는 92세까지 본 결과입니다.');
 for(const patch of [{spouseCurrentAge:45},{spouseEnabled:false},rent])assert.equal(at(patch),null);
});
test('a plan that counts as retired says so, whether it is meant or a typing mistake',()=>{
 assert.equal(retiredText(plan({retireAge:30})),'30세에 이미 은퇴한 계획입니다.');assert.equal(retiredText(plan({currentAge:60})),'60세에 이미 은퇴한 계획입니다.');
 assert.equal(retiredText(plan({})),null);
});
test('runs out for good: the first short age and the monthly amount',()=>{
 const input=plan(rent),r=calculateScenario(input),c=conclude(input);
 assert.equal(c.kind,'lasting');
 assert.equal(c.headline,`${r.depletionAge}세부터 돈이 모자랍니다 · 노후에 매달 약 ${c.gap}만원 부족`);
 assert.equal(statusText(r),`${r.depletionAge}세부터 부족`);
 assert.match(c.fixed.title,/^최대 .+원 부족$/);
 // The cut that would mend it is named, with a warning when it would leave less than people need.
 for(const patch of [rent,{retireAge:57}]){
  const i=plan(patch),{gap,fixed}=conclude(i),cut={...i,bridgeLivingCost:i.bridgeLivingCost-gap,retirementLivingCost:i.retirementLivingCost-gap},below=livingStandard(cut,calculateScenario(cut)).level==='below';
  assert.equal(below,patch===rent);assert.equal(fixed.text,`퇴직 후 생활비를 매달 ${gap}만원 줄이면 부족이 없어집니다.${below?' 다만 그러면 최소 생활비보다 적게 쓰게 됩니다.':''}`);
 }
 // However good the odds, a plan that runs short at a fixed return is never green, and bad odds make it red.
 for(const rate of [null,40,80,100])assert.notEqual(buildConclusion(input,r,rate).tone,'emerald');
 assert.equal(buildConclusion(input,r,40).tone,'red');
});
test('short for a while: the years are named and the plan is not called safe',()=>{
 const input=plan(once),r=calculateScenario(input),c=conclude(input);
 assert.equal(c.kind,'temporary');
 assert.equal(c.headline,`64세에 돈이 모자랍니다 · 노후에 매달 약 ${c.gap}만원 부족`);
 assert.match(c.fixed.text,/^그 뒤에는 회복합니다\. 퇴직 후 생활비를/);assert.equal(statusText(r),'64세 부족');
});
test('already retired: the amount counts from now',()=>{
 const c=conclude(plan(retired));
 assert.match(c.headline,/^63세부터 돈이 모자랍니다 · 지금부터 매달 약 \d+만원 부족$/);assert.match(c.fixed.text,/^지금부터 생활비를/);
});
test('market shock: both outcomes say the shock is included',()=>{
 assert.match(conclude(plan({projectionStress:true})).headline,/^시장 충격이 오면 \d+세부터 돈이 모자랍니다 · 노후에 매달 약 \d+만원 부족$/);
 const holds=plan({projectionStress:true,homePensionEnabled:true,retireAge:65}),at=rate=>buildConclusion(holds,calculateScenario(holds),rate).headline;
 assert.match(at(null),/^시장 충격이 와도 \d+세까지 버팁니다$/);
 assert.match(at(95),/^시장 충격이 와도 \d+세까지 버틸 가능성이 높습니다$/);assert.match(at(60),/^시장 충격이 오면 \d+세 전에 돈이 모자랄 위험이 큽니다$/);
 assert.match(conclude(plan({projectionStress:true,stressTest:'none'})).headline,/^수익률이 일정하면/);
});
test('money that runs out before retirement gets no monthly amount',()=>{
 const input=plan({savingsBalance:0,investmentBalance:0,workingLivingCost:450}),c=conclude(input);
 assert.equal(c.gap,null);assert.equal(c.headline,'올해부터 돈이 모자랍니다 · 퇴직 전부터 부족');assert.match(c.fixed.text,/^퇴직한 뒤의 생활비를 줄여도/);
});
test('a gap that no living cost can close gets no monthly amount',()=>{
 const c=conclude(plan({...retired,...rent,monthlyRent:400}));
 assert.equal(c.kind,'lasting');assert.equal(c.gap,null);assert.doesNotMatch(c.headline,/매달/);assert.match(c.fixed.text,/^생활비를 줄이는 것만으로는/);
});
test('the monthly amount is the smallest cut that leaves no short year',()=>{
 for(const patch of [rent,once,retired,{projectionStress:true},{retirementLivingCost:300}]){
  const input=plan(patch),r=calculateScenario(input),gap=monthlyGap(input,r);
  assert.ok(Number.isInteger(gap)&&gap>0);
  assert.equal(cutBy(input,gap).depletionAge,null);assert.notEqual(cutBy(input,gap-1).depletionAge,null);
 }
});
test('three suggestions of different kinds, best first, matching the plan they create',()=>{
 for(const patch of [{},rent,once,{retireAge:68},{projectionStress:true}]){
  const input=plan(patch),{mc,insights,targets}=computeAnalysis(input),items=pickAdjustments(input,insights,targets);
  assert.equal(items.length,3);
  const singles=items.filter(x=>!['combined','check'].includes(x.group)).map(x=>['housing','homePension'].includes(x.group)?'home':x.group);
  assert.equal(new Set(singles).size,singles.length);
  assert.ok(items.filter(x=>x.group==='combined').length<=1);
  if(insights.mode==='improve')assert.deepEqual(items.map(x=>x.newRate),items.map(x=>x.newRate).sort((a,b)=>b-a));
  for(const x of items){
   const made=normalizeInput({...input,...x.patch});assert.notDeepEqual(made,input);
   if(x.group==='check')assert.equal(x.checked,calculateScenario(made).depletionAge);
   else{assert.equal(x.baseRate,mc.successRate);assert.equal(x.newRate,runMonteCarlo(made).successRate);}
   assert.ok(adjustmentOutcome(x,insights.mode).length>0);
  }
 }
});
test('one kind of home change at most, and no pair when one change is enough',()=>{
 const item=(group,newRate,depletionTo=null)=>({key:group,group,newRate,depletionTo}),pick=items=>pickAdjustments({},{mode:'improve',items},null).map(x=>x.group);
 assert.deepEqual(pick([item('combined',99),item('homePension',97),item('housing',95),item('retirement',90),item('spending',80)]),['homePension','retirement','spending']);
 assert.deepEqual(pick([item('combined',70),item('retirement',60),item('spending',50,88),item('bridge',40,85)]),['combined','retirement','spending']);
});
test('a plan with room to spare is offered the largest step that still holds',()=>{
 const input=plan({retireAge:68}),{insights}=computeAnalysis(input);
 assert.equal(insights.mode,'relax');assert.deepEqual(insights.items.find(x=>x.group==='retirement').patch,{retireAge:65});
 assert.ok(insights.items.every(x=>x.newRate>=85));
});
test('results of a suggestion are written as before and after',()=>{
 const rows=(patch,mode='improve')=>adjustmentOutcome({group:'retirement',baseRate:40,newRate:80,depletionFrom:null,depletionTo:null,shortYearsFrom:0,shortYearsTo:0,shortfallDelta:0,...patch},mode).map(r=>`${r.label} ${r.from??''}→${r.to}`);
 assert.deepEqual(rows({}),['성공확률 40%→80%']);
 assert.deepEqual(rows({depletionFrom:57}),['성공확률 40%→80%','처음 부족 57세→없음']);
 assert.deepEqual(rows({depletionFrom:57,depletionTo:57,shortYearsFrom:9,shortYearsTo:4},'improve-weak'),['부족한 해 9년→4년']);
 assert.deepEqual(rows({depletionFrom:57,depletionTo:57,shortYearsFrom:9,shortYearsTo:9,shortfallDelta:1200},'improve-weak'),['마지막 부족액 →약 1,200만원 감소']);
});
