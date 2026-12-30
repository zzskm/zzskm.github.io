import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { runMonteCarlo } from '../../src/model/monteCarlo.js';
import { leastLivingCost, livingStandard, livingStandardText } from '../../src/insights/livingStandard.js';
import { buildConclusion, concerns, mcVerdict } from '../../src/insights/conclusion.js';
import { findInsights } from '../../src/insights/recommendations.js';
import { adjustmentLead, adjustmentOutcome, pickAdjustments } from '../../src/insights/adjustments.js';

const plan=patch=>normalizeInput({...KR_DEFAULTS,children:[],...patch});
const levelOf=patch=>{const input=plan(patch);return livingStandard(input,calculateScenario(input));};
const costs=n=>({retirementLivingCost:n,bridgeLivingCost:n});

test('the level compares the tightest retired year with the least and the comfortable cost',()=>{
 for(const [n,level] of [[100,'below'],[200,'between'],[350,'comfortable']])assert.equal(levelOf(costs(n)).level,level);
 const input=plan(costs(200)),r=calculateScenario(input),s=livingStandard(input,r),y=r.yearlyAssetFlow.find(row=>row.age===s.age);
 assert.ok(s.age>=input.retireAge);assert.equal(s.monthly,y.livingMonthly+y.maintMonthlyOut+y.medicalMonthly-y.careMonthly+y.healthInsMonthly);
 const alone=levelOf({...costs(150),spouseEnabled:false});assert.deepEqual([alone.people,alone.least,alone.comfortable],['single',139,198]);
});
test('rent, loans and care do not make a plan look better off',()=>{
 const base={...costs(150),applyHealthInsurance:false},rent={...base,housingMode:'monthly_rent',deposit:3000};
 assert.deepEqual(levelOf({...rent,monthlyRent:30}),levelOf({...rent,monthlyRent:200}));
 assert.deepEqual(levelOf({...base,careMonthlyCost:0}),levelOf({...base,careMonthlyCost:600}));
 assert.deepEqual(levelOf(base),levelOf({...base,monthlyMortgagePayment:300,mortgageBalance:60000}));
});
test('lasting on too little is said in the headline and in the sentence',()=>{
 const input=plan({...costs(100),savingsBalance:50000}),r=calculateScenario(input);
 assert.equal(r.depletionAge,null);
 for(const rate of [null,90,100]){const c=buildConclusion(input,r,rate);assert.match(c.headline,/버티지만 생활비가 최소 생활비보다 적습니다$/);assert.equal(c.tone,'amber');}
 assert.equal(buildConclusion(input,r,50).tone,'red');
 assert.match(livingStandardText(livingStandard(input,r)).sentence,/부부 최소 217만원보다 [\d,]+만원 적습니다/);
});
test('suggestions never cut spending below the least, nor offer to stop work sooner from there',()=>{
 const tight=plan({...costs(150),retireAge:53}),items=findInsights(tight,runMonteCarlo(tight).successRate).items;
 for(const i of items){const input=normalizeInput({...tight,...i.patch});if('retirementLivingCost' in i.patch)assert.notEqual(livingStandard(input,calculateScenario(input)).level,'below',i.label);}
 const poor=plan({...costs(100),savingsBalance:50000}),relaxed=findInsights(poor,runMonteCarlo(poor).successRate);
 assert.equal(relaxed.mode,'relax');assert.ok(relaxed.items.length>0&&relaxed.items.every(i=>['spending','least'].includes(i.group)));
 // Spending more is offered only when it is enough: 5 to 15% more of 100 stays below the least.
 for(const i of relaxed.items){const input=normalizeInput({...poor,...i.patch});assert.notEqual(livingStandard(input,calculateScenario(input)).level,'below',i.label);}
});
test('the step up to the least living cost is the smallest one that is enough in every year',()=>{
 for(const patch of [costs(120),{...costs(120),retireAge:50},{bridgeLivingCost:300,retirementLivingCost:120},{bridgeLivingCost:120,retirementLivingCost:300},{...costs(60),spouseEnabled:false},{...costs(150),retireAge:53},{...costs(120),currentAge:67,retireAge:60}]){
  const input=plan(patch),{amount,patch:raise}=leastLivingCost(input),at=n=>levelOf({...patch,...Object.fromEntries(Object.keys(raise).map(k=>[k,n]))}).level;
  assert.ok(Object.values(raise).every(v=>v===amount));assert.notEqual(at(amount),'below');assert.equal(at(amount-1),'below');
  for(const k of Object.keys(costs(0)))assert.equal(k in raise,input[k]<amount);   // a stage that already spends more is left alone
 }
 assert.equal(leastLivingCost(plan(costs(200))),null);
});
test('a plan below the least is offered that step in every situation, with what it does to both measures',()=>{
 for(const [patch,mode,place] of [[{...costs(120),savingsBalance:50000},'relax',0],[{...costs(120),savingsBalance:0,retireAge:50},'improve',2]]){
  const input=plan(patch),insights=findInsights(input,runMonteCarlo(input).successRate),items=pickAdjustments(input,insights,null),step=items[place];
  assert.equal(insights.mode,mode);assert.equal(step.group,'least');assert.equal(items.filter(i=>['least','spending'].includes(i.group)).length,1);
  const made=normalizeInput({...input,...step.patch});assert.equal(step.newRate,runMonteCarlo(made).successRate);
  const rows=adjustmentOutcome(step,insights.mode);assert.deepEqual(rows.slice(0,2),[{label:'노후 생활 수준',to:livingStandardText(livingStandard(made,calculateScenario(made))).title},{label:'성공확률',from:`${step.baseRate}%`,to:`${step.newRate}%`}]);
 }
 const fine=plan(costs(200));assert.ok(findInsights(fine,runMonteCarlo(fine).successRate).items.every(i=>i.group!=='least'));
});
test('spending too little is never announced as room to spare',()=>{
 const lead=patch=>{const input=plan(patch),insights=findInsights(input,runMonteCarlo(input).successRate),items=pickAdjustments(input,insights,null);return [insights.mode,items.find(i=>i.group==='least'),adjustmentLead(insights.mode,items)];};
 // Every case holds on 80만원 a month, and hardly any on the least living cost.
 const [mode,step,text]=lead({currentAge:60,retireAge:60,spouseEnabled:false,hasMortgage:false,mortgageBalance:0,savingsBalance:20000,investmentBalance:0,...costs(80)});
 assert.equal(mode,'relax');assert.equal(step.baseRate,100);assert.ok(step.newRate<75);assert.equal(text,'최소 생활비까지 늘려도 되는지 확인해 보세요.');
 // Among improvements it is the one that costs success, so the line names it.
 const [other,last,words]=lead({...costs(120),savingsBalance:0,retireAge:50});assert.equal(other,'improve');assert.ok(last.newRate<last.baseRate);assert.equal(words,'효과가 큰 순서입니다. 최소 생활비까지 늘리는 경우도 넣었습니다.');
 assert.equal(lead({...costs(250),savingsBalance:90000})[2],'여유가 있어 이런 선택도 할 수 있습니다.');
 assert.equal(adjustmentLead('relax',[{group:'retirement'}],true),'입력을 고치면 조정안도 달라집니다.');   // a result that looks better than it is promises nothing
 // Without a card that helps, no line says that there is one.
 assert.equal(adjustmentLead('relax',[{group:'check'}]),'나쁜 경우에도 버티는지 확인해 보세요.');
 assert.equal(adjustmentLead('improve-weak',[{group:'check'}]),'한두 가지를 바꿔서는 나아지지 않습니다.');
 assert.equal(adjustmentLead('improve-weak',[{group:'least'},{group:'check'}]),'한두 가지를 바꿔서는 나아지지 않습니다. 최소 생활비까지 늘리는 경우도 넣었습니다.');
});
test('the amount spent is explained as a sum, and too little has one name',()=>{
 const input=plan({...costs(120),savingsBalance:50000}),r=calculateScenario(input),s=livingStandard(input,r),text=livingStandardText(s);
 const [total,living,others,least,short]=text.sentence.match(/\d[\d,]*(?=만)/g).map(n=>Number(n.replace(',','')));
 assert.equal(living+others,total);assert.equal(total,s.monthly);assert.equal(least-total,short);assert.match(text.sentence,/생활비 120만 \+ 관리비·의료비·건강보험료 \d+만/);
 assert.deepEqual([text.title,text.short,concerns(input,r)],['최소 생활비보다 적음','최소 생활비보다 적음',['최소 생활비보다 적음']]);
 for(const rate of [90,95,100])assert.equal(mcVerdict(rate).text,'높은 편');   // the rate says nothing about living well
 for(const n of [100,200,400]){const other=plan(costs(n));assert.match(livingStandardText(livingStandard(other,calculateScenario(other))).sentence,/^가장 빠듯한 \d+세에 월 [\d,]+만원을 씁니다\(/);}   // the year is never named without saying why
 const enough=plan({...costs(250),savingsBalance:90000});assert.deepEqual(concerns(enough,calculateScenario(enough)),[]);
 const short2=plan({...costs(120),savingsBalance:0,investmentBalance:0,retireAge:45}),r2=calculateScenario(short2);assert.ok(r2.depletionAge>45);assert.deepEqual(concerns(short2,r2),[`${r2.depletionAge}세부터 부족`]);
});
