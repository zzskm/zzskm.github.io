import test from 'node:test';
import assert from 'node:assert/strict';
import { ASSUMPTIONS } from '../../src/model/assumptions.js';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { runMonteCarlo } from '../../src/model/monteCarlo.js';
import { ageBands, planEvents, groupMonthlyFlow } from '../../src/features/results/monthlyFlow.js';
import { buildCandidates } from '../../src/insights/candidates.js';

const YEAR={year:2026};
// 55세, 배우자 53세, 자녀 없음, 집 3억, 대출 2억(월 100만, 4%), 투자·예금 각 1억, 60세에 60%로 축소.
const plan=patch=>normalizeInput({...KR_DEFAULTS,currentAge:55,spouseCurrentAge:53,children:[],housePrice:30000,hasMortgage:true,mortgageBalance:20000,monthlyMortgagePayment:100,mortgageRate:4,
 investmentBalance:10000,savingsBalance:10000,downsizeEnabled:true,downsizeAge:60,downsizeRatio:0.6,downsizeCostRate:0,...patch});
const run=patch=>calculateScenario(plan(patch),undefined,ASSUMPTIONS,YEAR);
const at=(r,age)=>r.yearlyAssetFlow.find(y=>y.age===age);
const near=(actual,expected,tolerance=1)=>assert.ok(Math.abs(actual-expected)<=tolerance,`${actual} ≠ ${expected}`);
// Nothing moves except the home and the loan: no returns, no prices, no spending.
const still={currentAge:65,retireAge:60,selfLifeExpectancy:80,spouseEnabled:false,housePrice:30000,houseInflationRate:0,inflationRate:0,investmentReturnRate:0,savingsReturnRate:0,mortgageRate:0,
 monthlyMortgagePayment:0,housingMaintenance:0,bridgeLivingCost:0,retirementLivingCost:0,selfNpInputMode:'manual',selfNpManualMonthly:0,applyMedicalCost:false,careEnabled:false,applyHealthInsurance:false,applyBasicPension:false,
 downsizeAge:67,savingsBalance:5000,investmentBalance:5000};
const PRIORITIES=['scheduled','surplus','buffered'];

test('the reference plan pays its loan down with the money from the sale',()=>{
 near(at(run({downsizeEnabled:false}),60).mortgage,14958);
 near(at(run({}),60).mortgage,3251);
 assert.equal(runMonteCarlo(plan({}),ASSUMPTIONS,YEAR).successRate,17);   // 8 without the move to rent
});
for(const mortgagePriority of PRIORITIES){
 test(`the sale repays the loan first and only the rest is saved (${mortgagePriority})`,()=>{
  // 'buffered' would repay from savings before the sale. Without savings only the sale can.
  const start=mortgagePriority==='buffered'?{savingsBalance:0}:{};
  // A home of 30,000 of which 60% is kept brings 12,000.
  for(const [loan,repaid,left] of [[5000,5000,0],[12000,12000,0],[20000,12000,8000],[0,0,0]]){
   const r=run({...still,...start,mortgagePriority,mortgageBalance:loan}),[e]=r.downsizeEvents,before=at(r,66),after=at(r,67);
   for(const [key,value] of Object.entries({liquidated:12000,repaid,loanLeft:left,toSavings:12000-repaid,newHouse:18000}))near(e[key],value,1e-6);
   assert.equal(after.mortgage,left);assert.equal(after.financialSavings-before.financialSavings,12000-repaid);
   assert.equal(after.financialInvestments,5000);
   assert.equal(after.netWorth,before.netWorth);
  }
 });
}
test('net worth falls by the moving cost and nothing else',()=>{
 for(const mortgageBalance of [0,5000,20000])for(const downsizeCostRate of [0,2,10]){
  const r=run({...still,mortgagePriority:'scheduled',mortgageBalance,downsizeCostRate});
  assert.equal(at(r,66).netWorth-at(r,67).netWorth,300*downsizeCostRate);
  assert.equal(r.downsizeEvents[0].cost,300*downsizeCostRate);
 }
});
test('a moving cost above the money from the sale comes from savings, then investments, and leaves the loan alone',()=>{
 const r=run({...still,mortgagePriority:'scheduled',mortgageBalance:8000,downsizeRatio:1,downsizeCostRate:2,savingsBalance:200}),y=at(r,67);
 assert.deepEqual([y.financialSavings,y.financialInvestments,y.mortgage],[0,4600,8000]);
 assert.equal(r.downsizeEvents[0].repaid,0);
});
test('the repayment uses the money of that year, after the regular payment',()=>{
 // 5% inflation: the loan is nominal while the home price is in today's money.
 const r=run({...still,mortgagePriority:'scheduled',inflationRate:5,houseInflationRate:5,mortgageRate:4,monthlyMortgagePayment:50,mortgageBalance:20000}),[e]=r.downsizeEvents;
 let loan=20000;for(let n=0;n<3;n++)loan=loan*1.04-600;
 near(e.repaid,12000,0.01);near(e.loanLeft,loan/1.05**2-12000,0.01);
 near(at(r,67).mortgage,(loan-12000*1.05**2)/1.05**3);
 near(at(r,68).mortgage,((loan-12000*1.05**2)*1.04-600)/1.05**4);   // same rate and payment in the new home
});
test('the lump repayment is an event, not a monthly expense',()=>{
 for(const patch of [{},{mortgageBalance:5000,monthlyMortgagePayment:60}])for(const mortgagePriority of PRIORITIES){
  const kept=run({...patch,mortgagePriority,downsizeEnabled:false}),sold=run({...patch,mortgagePriority});
  if(mortgagePriority==='scheduled')assert.equal(at(sold,60).mortgageMonthly,at(kept,60).mortgageMonthly);
  for(const y of sold.yearlyAssetFlow)near(groupMonthlyFlow(y).net,y.cashflowMonthly+y.extraSavingMonthly,5);
 }
 const labels=patch=>{const input=plan(patch),r=calculateScenario(input,undefined,ASSUMPTIONS,YEAR),events=planEvents(input,r);assert.deepEqual(ageBands(input,r).flatMap(b=>b.events),events);return events.map(e=>e.label);};
 assert.ok(labels({}).includes('집 줄이고 대출 일부 갚음'));
 const cleared=labels({mortgageBalance:12000});assert.ok(cleared.includes('집 줄이고 대출 다 갚음'));assert.ok(!cleared.includes('대출 다 갚음'));
 assert.ok(labels({hasMortgage:false}).includes('집 줄이기'));
});
test('the moving cost defaults to 2% and the suggestion says where the money goes',()=>{
 const {downsizeCostRate,...old}=plan({});
 assert.equal(downsizeCostRate,0);assert.equal(normalizeInput(old).downsizeCostRate,2);
 const why=patch=>buildCandidates(plan({downsizeEnabled:false,...patch})).find(c=>c.group==='housing').why;
 assert.match(why({}),/이사 비용.*대출/);assert.doesNotMatch(why({hasMortgage:false}),/대출/);
});
