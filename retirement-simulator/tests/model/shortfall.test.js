import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { CURRENT_YEAR } from '../../src/model/assumptions.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { runMonteCarlo } from '../../src/model/monteCarlo.js';
import { retirementReadinessInvestmentTarget } from '../../src/insights/targets.js';
import { buildConclusion } from '../../src/insights/conclusion.js';
import { firstShortText, maxShortfall, shortfallKind, shortfallRanges } from '../../src/insights/shortfall.js';
import { adjustmentOutcome } from '../../src/insights/adjustments.js';

const plan=patch=>normalizeInput({...KR_DEFAULTS,children:[{id:'c',birthYear:CURRENT_YEAR-8}],...patch});
const negatives=r=>r.yearlyAssetFlow.filter(y=>y.financialAssets<0);
// Retires at 50, runs out in the late fifties, recovers by downsizing at 70, then runs out again.
const twice=()=>plan({retireAge:50,retirementLivingCost:220,housePrice:80000,downsizeEnabled:true,downsizeAge:70,downsizeRatio:0.3});
// Short only just before the downsizing at 65.
const once=()=>plan({retireAge:53,housePrice:60000,downsizeEnabled:true,downsizeAge:65,downsizeRatio:0.3,medicalCostMultiplier:0.5});

test('a shortfall that later recovers is reported from its first year',()=>{
 const r=calculateScenario(twice()),neg=negatives(r);
 assert.equal(r.depletionAge,neg[0].age);
 assert.equal(r.shortfallPeriods.length,2);
 const [first,last]=r.shortfallPeriods;
 assert.equal(first.startAge,neg[0].age);assert.equal(first.endAge,69);assert.equal(first.recovers,true);
 assert.equal(last.endAge,r.simEndAge);assert.equal(last.recovers,false);
 assert.equal(first.maxShortfall,Math.max(...neg.filter(y=>y.age<=69).map(y=>-y.financialAssets)));
 assert.equal(r.shortfallPeriods.reduce((n,p)=>n+p.endAge-p.startAge+1,0),neg.length);
 assert.equal(shortfallKind(r),'repeated');
});
test('a recovered shortfall still fails readiness, simulation success and the investment target',()=>{
 const input=once(),r=calculateScenario(input);
 assert.equal(r.shortfallPeriods.length,1);assert.equal(r.shortfallPeriods[0].recovers,true);
 assert.equal(r.depletionAge,r.shortfallPeriods[0].startAge);
 assert.ok(r.readinessRatio<100);
 assert.equal(shortfallKind(r),'temporary');
 assert.equal(runMonteCarlo({...input,returnVolatility:0},undefined,{runs:5}).successRate,0);
 const target=retirementReadinessInvestmentTarget(input,r);
 assert.ok(target.additionalAtRetirement>0);
 assert.deepEqual(calculateScenario(input,undefined,undefined,{retirementTopUp:target.additionalAtRetirement}).shortfallPeriods,[]);
});
test('a temporary shortfall before retirement counts as a shortfall',()=>{
 const input=plan({savingsBalance:0,investmentBalance:0,monthlyAddSaving:0,workingLivingCost:215,children:[{id:'a',birthYear:CURRENT_YEAR-16},{id:'b',birthYear:CURRENT_YEAR-17}],hasMortgage:false,bridgeLivingCost:50,retirementLivingCost:50});
 const r=calculateScenario(input);
 assert.ok(r.depletionAge<input.retireAge);assert.equal(shortfallKind(r),'temporary');
 assert.ok(r.readinessRatio<100);
 assert.equal(runMonteCarlo({...input,returnVolatility:0},undefined,{runs:5}).successRate,0);
 // More money at retirement cannot repair a gap that comes earlier.
 const target=retirementReadinessInvestmentTarget(input,r);
 assert.equal(target.additionalAtRetirement,null);assert.equal(target.shortBeforeRetirement,true);
});
test('zero assets with covered spending are not a shortfall',()=>{
 const r=calculateScenario(plan({savingsBalance:0,investmentBalance:0,selfCurrentSalary:0,spouseEnabled:false,children:[],hasMortgage:false,housePrice:0,housingMaintenance:0,workingLivingCost:0,bridgeLivingCost:0,retirementLivingCost:0,monthlyAddSaving:0,applyMedicalCost:false,careEnabled:false,applyHealthInsurance:false,applyBasicPension:false}));
 assert.ok(r.yearlyAssetFlow.every(y=>y.financialAssets===0));
 assert.equal(r.depletionAge,null);assert.deepEqual(r.shortfallPeriods,[]);assert.equal(r.readinessRatio,100);
 assert.equal(shortfallKind(r),'none');
});
test('a gap that reaches the end of the plan is reported as lasting',()=>{
 const input=plan({retirementLivingCost:300}),r=calculateScenario(input),neg=negatives(r);
 assert.equal(r.depletionAge,neg[0].age);assert.equal(neg.at(-1).age,r.simEndAge);
 assert.deepEqual(r.shortfallPeriods.map(p=>[p.startAge,p.endAge,p.recovers]),[[neg[0].age,92,false]]);
 assert.equal(shortfallKind(r),'lasting');
});
test('texts separate a recovered gap from one that lasts',()=>{
 const make=shortfallPeriods=>({simEndAge:92,depletionAge:shortfallPeriods[0]?.startAge??null,shortfallPeriods,yearlyAssetFlow:[]});
 const gap={startAge:57,endAge:69,maxShortfall:31478,recovers:true},single={startAge:64,endAge:64,maxShortfall:2170,recovers:true},end={startAge:89,endAge:92,maxShortfall:12389,recovers:false};
 // The headline names the years; the line below it says how much is missing at most and whether it comes back.
 const told=periods=>{const c=buildConclusion(normalizeInput(KR_DEFAULTS),{...make(periods),downsizeEvents:[]},null,30);return [c.headline,c.fixed.title,c.fixed.text];},cut='퇴직 후 생활비를 매달 30만원 줄이면 부족이 없어집니다.';
 assert.deepEqual(told([gap]),['57~69세에 돈이 모자랍니다 · 퇴직 전부터 부족','최대 3.1억원 부족','그 뒤에는 회복합니다. 퇴직한 뒤의 생활비를 줄여도 해결되지 않습니다. 지금의 지출과 저축을 먼저 조정해 주세요.']);
 assert.deepEqual(told([single]),['64세에 돈이 모자랍니다 · 노후에 매달 약 30만원 부족','최대 2,170만원 부족',`그 뒤에는 회복합니다. ${cut}`]);
 assert.deepEqual(told([end]),['89세부터 돈이 모자랍니다 · 노후에 매달 약 30만원 부족','최대 1.2억원 부족',cut]);
 assert.deepEqual(told([single,end]),['64세, 89~92세에 돈이 모자랍니다 · 노후에 매달 약 30만원 부족','최대 1.2억원 부족',`중간에 회복하지만 다시 모자랍니다. ${cut}`]);
 assert.equal(shortfallRanges(make([gap,end])),'57~69세, 89~92세');assert.equal(maxShortfall(make([])),0);
 // The dot in the chart says "from" only where the gap lasts.
 assert.deepEqual([[gap],[single],[end],[single,end]].map(p=>firstShortText(make(p))),['57~69세 부족','64세 부족','89세부터 부족','64세 부족']);
});
test('diagnosis and suggestions use the first shortfall',()=>{
 const input=once(),r=calculateScenario(input);
 assert.match(buildConclusion(input,r).fixed.text,/회복합니다/);
 assert.match(buildConclusion(twice(),calculateScenario(twice())).headline,/57~69세, \d+~92세에 돈이 모자랍니다/);
 assert.deepEqual(adjustmentOutcome({depletionFrom:57,depletionTo:null},'improve-weak'),[{label:'처음 부족',from:'57세',to:'없음'}]);
});
