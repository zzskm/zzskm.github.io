import test from 'node:test';
import assert from 'node:assert/strict';
import { ASSUMPTIONS } from '../../src/model/assumptions.js';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { homePensionQuote } from '../../src/model/homePension.js';
import { homePlan, homePlanPatch } from '../../src/model/effectiveInput.js';
import { buildCandidates } from '../../src/insights/candidates.js';
import { findInsights } from '../../src/insights/recommendations.js';
import * as v6 from '../../src/model/archive/v6.js';

const owner={currentAge:70,retireAge:60,selfLifeExpectancy:90,spouseEnabled:false,children:[],hasMortgage:false,housePrice:50000,houseInflationRate:2.5,inflationRate:2.5,
 homePensionEnabled:true,homePensionAge:70,applyBasicPension:false};
const plan=patch=>normalizeInput({...KR_DEFAULTS,...owner,...patch});
const run=patch=>calculateScenario(plan(patch),undefined,ASSUMPTIONS,{year:2026});
const near=(actual,expected,tolerance)=>assert.ok(Math.abs(actual-expected)<=tolerance,`${actual} ≠ ${expected}`);

test('monthly payments match the published table',()=>{
 // 만원. 한국주택금융공사 월지급금 일람표 2026.6.1: 나이, 시세, 월지급금
 for(const [age,price,monthly] of [[55,10000,15.6],[60,60000,126.4],[65,30000,75.8],[70,50000,153.9],[70,120000,341.4],[75,90000,343.1],[80,90000,406],[90,50000,441.2]])
  near(homePensionQuote({price,youngerAge:age}).monthly,monthly,0.15);
});
test('refusals say why',()=>{
 assert.match(homePensionQuote({price:30000,youngerAge:54}).reason,/55세가 되어야/);
 assert.match(homePensionQuote({price:180000,youngerAge:70}).reason,/공시가격이 12억원을 넘어/);
 assert.match(homePensionQuote({price:0,youngerAge:70}).reason,/집값이 0/);
 // The loan limit at 70 with a 5억 home is 13,275 × 2 = 26,550; at most 90% of it can repay an old loan.
 assert.equal(homePensionQuote({price:50000,mortgage:23800,youngerAge:70}).eligible,true);
 assert.match(homePensionQuote({price:50000,mortgage:23900,youngerAge:70}).reason,/대출을 먼저 줄여야/);
});
test('the younger partner sets the amount and an age under 55 blocks it',()=>{
 const couple=age=>run({spouseEnabled:true,spouseCurrentAge:age,spouseRetireAge:40,spouseLifeExpectancy:95});
 near(couple(65).homePension.monthly,126.4,0.1);
 near(couple(75).homePension.monthly,153.9,0.1);
 const early=couple(54);
 assert.equal(early.homePension.eligible,false);assert.ok(early.yearlyAssetFlow.every(y=>y.homePensionMonthly===0&&y.homePensionLoan===0));
});
test('the fixed payment loses value with prices while the debt grows',()=>{
 const rows=run({}).yearlyAssetFlow;
 assert.equal(rows[0].homePensionMonthly,154);
 near(rows[10].homePensionMonthly,153.9/1.025**10,0.5);   // 120.2
 // By hand after the first year: (500 fee) × 1.0554 + 1846.8 × 1.0277 = 2425.7, in today's money 2366.5
 near(rows[0].homePensionLoan,(500*1.0554+1846.8*1.0277)/1.025,1);
 let loan=500;for(let n=0;n<10;n++)loan=loan*1.0554+1846.8*1.0277;
 near(rows[9].homePensionLoan,loan/1.025**10,2);
});
test('the debt never exceeds the home and payments go on for the partner left behind',()=>{
 const r=run({selfLifeExpectancy:75,spouseEnabled:true,spouseCurrentAge:70,spouseLifeExpectancy:105,houseInflationRate:0});
 const last=r.yearlyAssetFlow.at(-1);
 assert.equal(last.homePensionLoan,last.houseValue);
 near(last.netWorth,last.financialAssets,1);
 assert.ok(r.yearlyAssetFlow.every(y=>y.netWorth>=y.financialAssets-1));
 const both=run({selfLifeExpectancy:105,spouseEnabled:true,spouseCurrentAge:70,spouseLifeExpectancy:105,houseInflationRate:0});
 assert.deepEqual(r.yearlyAssetFlow.map(y=>y.homePensionMonthly),both.yearlyAssetFlow.map(y=>y.homePensionMonthly));
});
test('an old loan is repaid from the pension limit and lowers the payment',()=>{
 const r=run({hasMortgage:true,mortgageBalance:10000,monthlyMortgagePayment:80});
 near(r.homePension.monthly,153.9*(1-10000/26550),0.1);
 assert.ok(r.yearlyAssetFlow.every(y=>y.mortgage===0&&y.mortgageMonthly===0));
 near(r.yearlyAssetFlow[0].homePensionLoan,((10000+500)*1.0554+r.homePension.monthly*12*1.0277)/1.025,2);
});
test('payments are not income for the basic pension and the money received counts as debt',()=>{
 const base={applyBasicPension:true,savingsBalance:15000,investmentBalance:0,selfNpInputMode:'manual',selfNpManualMonthly:0};
 const first=patch=>run({...base,...patch}).yearlyAssetFlow.filter(y=>y.basicPensionMonthly>0).length;
 assert.ok(first({housePrice:90000})>=first({housePrice:90000,homePensionEnabled:false}));
});
test('one plan for the home, readable by older screens',()=>{
 assert.equal(homePlan(normalizeInput(KR_DEFAULTS)),'none');
 for(const mode of ['none','downsize','pension'])assert.equal(homePlan({...KR_DEFAULTS,...homePlanPatch(mode)}),mode);
 // An older screen that turns downsizing on leaves the unknown field alone.
 const both=run({downsizeEnabled:true,downsizeAge:72});
 assert.equal(both.homePension,null);assert.equal(both.downsizeEvents.filter(e=>!e.toRent).length,1);
 assert.equal(v6.normalizeInput(plan({})).downsizeEnabled,false);
 assert.equal(run({housingMode:'jeonse',deposit:10000}).homePension,null);
});
test('suggestions offer one home pension and never pair it with downsizing',()=>{
 // House prices are fixed so that the home pension ranks among the four suggestions whatever the default is.
 const input=normalizeInput({...KR_DEFAULTS,retirementLivingCost:240,houseInflationRate:3});
 const pensions=buildCandidates(input).filter(c=>c.group==='homePension');
 assert.ok(pensions.length>0);
 for(const c of pensions)assert.equal(calculateScenario(normalizeInput({...input,...c.patch})).homePension.eligible,true);
 const items=findInsights(input,40).items;
 assert.ok(items.some(i=>i.patch.homePensionEnabled));
 assert.ok(items.every(i=>!(i.patch.homePensionEnabled&&i.patch.downsizeEnabled)));
 assert.equal(buildCandidates({...input,...homePlanPatch('pension')}).some(c=>['housing','homePension'].includes(c.group)),false);
 assert.equal(buildCandidates(normalizeInput({...KR_DEFAULTS,housePrice:200000})).some(c=>c.group==='homePension'),false);
});
