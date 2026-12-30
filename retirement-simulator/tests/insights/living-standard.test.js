import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { runMonteCarlo } from '../../src/model/monteCarlo.js';
import { livingStandard, livingStandardText } from '../../src/insights/livingStandard.js';
import { buildConclusion } from '../../src/insights/conclusion.js';
import { findInsights } from '../../src/insights/recommendations.js';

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
 assert.equal(relaxed.mode,'relax');assert.ok(relaxed.items.length>0&&relaxed.items.every(i=>i.group==='spending'));
});
