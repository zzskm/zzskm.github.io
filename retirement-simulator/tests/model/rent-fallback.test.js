import test from 'node:test';
import assert from 'node:assert/strict';
import { ASSUMPTIONS } from '../../src/model/assumptions.js';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { buildConclusion } from '../../src/insights/conclusion.js';
import { planEvents } from '../../src/features/results/monthlyFlow.js';

// Retired and alone, no income, returns or price changes: 100 a month for living is all that moves.
const plan=patch=>normalizeInput({...KR_DEFAULTS,currentAge:65,retireAge:60,selfLifeExpectancy:90,spouseEnabled:false,children:[],housePrice:30000,hasMortgage:false,mortgageBalance:0,monthlyMortgagePayment:0,mortgageRate:0,mortgagePriority:'scheduled',
 houseInflationRate:0,inflationRate:0,investmentReturnRate:0,savingsReturnRate:0,housingMaintenance:0,bridgeLivingCost:100,retirementLivingCost:100,lateLifeSpendingCut:0,selfNpInputMode:'manual',selfNpManualMonthly:0,
 applyMedicalCost:false,careEnabled:false,applyHealthInsurance:false,applyBasicPension:false,savingsBalance:3000,investmentBalance:0,downsizeEnabled:true,downsizeAge:67,downsizeRatio:0.5,downsizeCostRate:2,...patch});
const run=patch=>calculateScenario(plan(patch),undefined,ASSUMPTIONS,{year:2026});
const at=(r,age)=>r.yearlyAssetFlow.find(y=>y.age===age);
const moveOf=r=>r.downsizeEvents.find(e=>e.toRent);

test('a downsized home is sold for a deposit and rent when the money runs out',()=>{
 const r=run({}),e=moveOf(r),before=at(r,e.age-1),year=at(r,e.age),after=at(r,e.age+1);
 // 3,000 - 2 x 1,200 + 14,400 from downsizing at 67 lasts until 79.
 assert.equal(e.age,79);
 assert.deepEqual([e.liquidated,e.cost,e.repaid,e.deposit,e.toSavings,e.rent],[15000,300,0,2500,12200,70]);
 assert.equal(before.housingMode,'own');assert.deepEqual([year.housingMode,year.houseValue,year.deposit],['monthly_rent',0,2500]);
 assert.equal(year.netWorth,before.netWorth-1200-300);
 assert.equal(after.rentMonthlyOut,70);assert.equal(after.financialAssets,year.financialAssets-(100+70)*12);
 assert.ok(r.depletionAge===null||r.depletionAge>e.age);
 assert.equal(r.downsizeEvents.filter(x=>x.toRent).length,1);
});
test('the remaining loan is repaid from the sale first, and a home worth no more than its loan is kept',()=>{
 const e=moveOf(run({hasMortgage:true,mortgageBalance:18000}));
 assert.ok(e.repaid>0);assert.ok(Math.abs(e.liquidated-e.cost-e.repaid-e.deposit-e.toSavings)<1e-6);
 const under=run({hasMortgage:true,mortgageBalance:40000});
 assert.equal(moveOf(under),undefined);assert.equal(under.yearlyAssetFlow.at(-1).housingMode,'own');
});
test('money that lasts, or a home that is meant to stay, never triggers the move',()=>{
 assert.equal(moveOf(run({savingsBalance:100000})),undefined);
 const stay={downsizeEnabled:false};
 assert.equal(moveOf(run(stay)),undefined);
 const e=moveOf(run({...stay,allowAutoHousingConversion:true}));
 assert.equal(e.label,'집 팔고 월세로 이사');assert.equal(e.liquidated,30000);
 // Running out before the chosen age is still reported, so that the age can be brought forward.
 const late=run({downsizeAge:75});assert.equal(late.depletionAge,67);assert.ok(moveOf(late).age>75);
});
test('a home that pays a home pension is not sold',()=>{
 const r=run({downsizeEnabled:false,homePensionEnabled:true,homePensionAge:65,allowAutoHousingConversion:true,savingsBalance:20000,retirementLivingCost:400,bridgeLivingCost:400});
 assert.equal(r.homePension?.eligible,true);assert.equal(moveOf(r),undefined);
});
test('the move is named in the events and in the conclusion',()=>{
 const input=plan({}),r=run({});
 assert.ok(planEvents(input,r).some(e=>e.age===79&&e.label==='집 팔고 월세로 이사'));
 assert.ok(buildConclusion(input,r).details.some(s=>s==='79세에 돈이 바닥나 집을 팔고 월세로 옮긴 결과입니다.'));
});
