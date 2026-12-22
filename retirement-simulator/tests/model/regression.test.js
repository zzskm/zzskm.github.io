import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
// This file guards the frozen kr-v6 model, which tells owners of saved plans what they saw before kr-v7.
// The current model is covered by v7-golden.test.js and the tests named after each assumption.
import { KR_DEFAULTS, CURRENT_YEAR, effectiveHousing, normalizeInput, calculateScenario, healthInsuranceYearly, runScenarioBand,
 runMonteCarlo, grossToNetAnnual, netToGrossAnnual, estimatedPensionMonthlyFor, pensionClaimFactor } from '../../src/model/archive/v6.js';
const legacy = createRequire(import.meta.url)('../fixtures/legacy-model.cjs');
const fixtures = [
 {}, {spouseEnabled:false,children:[],housingMode:'monthly_rent',deposit:5000,monthlyRent:80},
 {housingMode:'jeonse',deposit:40000,investmentBalance:0,savingsBalance:0},
 {currentAge:59,retireAge:60,selfPensionStartAge:65,spouseEnabled:false},
 {investmentBalance:1000000,savingsBalance:500000,hasMortgage:false},
 {withdrawalStrategy:'4pct'}, {withdrawalStrategy:'vpw'},
 {selfNpInputMode:'manual',selfNpManualMonthly:120,spouseNpInputMode:'manual',spouseNpManualMonthly:80},
 {downsizeEnabled:true,downsizeAge:65,downsizeRatio:0.4},
 {housingMode:'own',housePrice:0,mortgageBalance:0,savingsBalance:0,investmentBalance:0,selfCurrentSalary:0,spouseEnabled:false},
 {selfLifeExpectancy:105,spouseLifeExpectancy:105},
 {investmentReturnRate:0,returnVolatility:0,inflationRate:8},
 {investmentReturnRate:12,returnVolatility:30,inflationRate:0},
 {children:[{id:'a',birthYear:2026},{id:'b',birthYear:2005}]},
 {applyMedicalCost:false,applyHealthInsurance:false,applyBasicPension:false,includeSeveranceLumpSum:true},
];
// Results that intentionally differ from the legacy model, by fixture index. Everything else must stay equal.
const CHANGED = {
 // A2: the plan is already short at 57-59, before the automatic house sale at 60 repairs it.
 // Legacy ignored that gap and reported only the later one that starts at 63.
 11:{pessimistic:{depletionAge:57},mid:{depletionAge:59},sequenceShock:{depletionAge:59},mc:{medianDepletionAge:59}},
 // A6: legacy added yearly DC contributions on top of the lump sum. Without DC, all of legacy's results still hold.
 14:{assumptions:{...legacy.ASSUMPTIONS,assetRules:{...legacy.ASSUMPTIONS.assetRules,dcAnnualContributionSalaryDivisor:Infinity}}},
};
// Children are born relative to the plan year so that expected ages do not move with the calendar.
const shiftChildren=children=>children.map(c=>({...c,birthYear:c.birthYear+CURRENT_YEAR-2026}));
const legacyPlan=(patch={})=>({...legacy.KR_DEFAULTS,...patch,children:shiftChildren(patch.children??legacy.KR_DEFAULTS.children)});
const withoutNew=result=>{ if(!result)return result; const {shortfallPeriods,...rest}=result; return rest; };
const BANDS=['pessimistic','mid','optimistic','sequenceShock'];
function assertLegacyParity(input,legacyInput,changed={}) {
 const expected=legacy.runScenarioBand(legacyInput,changed.assumptions),actual=runScenarioBand(input);
 for(const key of BANDS)assert.deepEqual(withoutNew(actual[key]),expected[key]&&{...expected[key],...changed[key]},key);
 assert.equal(actual.stressKey,expected.stressKey);
 assert.deepEqual(calculateScenario(input),actual.mid);
 assert.deepEqual(runMonteCarlo(input,undefined,{runs:50}),{...legacy.runMonteCarlo(legacyInput,changed.assumptions,{runs:50}),...changed.mc});
}
for (const [idx,patch] of fixtures.entries()) {
 test(`legacy parity: complete yearly flows, housing, pension, withdrawal and seeded MC ${idx}`,()=>{
  const legacyInput=legacy.normalizeInput(legacyPlan(patch));
  const input=normalizeInput({...legacyPlan(patch),mortgagePriority:'scheduled',allowAutoHousingConversion:true});
  const {mortgagePriority,allowAutoHousingConversion,asOfYear,dcContributionEnabled,...legacyShape}=input;
  // A4: stored values now survive a housing type change; the calculated view still matches legacy.
  const {hasMortgage:_,...housing}=effectiveHousing(input);
  assert.deepEqual({...legacyShape,...housing},legacyInput);
  assertLegacyParity(input,legacyInput,CHANGED[idx]);
  assert.ok(calculateScenario(input).yearlyAssetFlow.every(r=>Object.values(r).every(v=>typeof v!=='number'||Number.isFinite(v))));
 });
}
test('historical 2026 default regression golden values stay unchanged',()=>{
 const actual=calculateScenario(normalizeInput({...legacyPlan(),mortgagePriority:'scheduled',allowAutoHousingConversion:true}));
 const golden=JSON.parse(requireGolden());
 for(const [key,value] of Object.entries(golden)) assert.deepEqual(actual[key],value,key);
});
function requireGolden(){return readFileSync(new URL('../fixtures/default-2026.json',import.meta.url),'utf8');}
test('fixed-seed repeatability and zero-volatility limit',()=>{
 const input=normalizeInput({...KR_DEFAULTS,returnVolatility:0});
 const a=runMonteCarlo(input,undefined,{runs:100});
 assert.deepEqual(a,runMonteCarlo(input,undefined,{runs:100}));
 assert.equal(a.successRate,calculateScenario(input).depletionAge===null?100:0);
});
test('tax round trips and unchanged policy boundaries',()=>{
 for(const gross of [0,500,1400,1500,3300,4500,5000,7000,8800,10000,12000,15000,100000]) {
  assert.equal(grossToNetAnnual(gross),legacy.grossToNetAnnual(gross));
  assert.ok(Math.abs(netToGrossAnnual(grossToNetAnnual(gross))-gross)<=1);
 }
});
test('manual pension and claim adjustment boundaries',()=>{
 assert.equal(pensionClaimFactor(50,65),0.7);
 assert.equal(pensionClaimFactor(80,65),1.36);
 const input=normalizeInput({...KR_DEFAULTS,selfNpInputMode:'manual',selfNpManualMonthly:123});
 assert.equal(estimatedPensionMonthlyFor(input,'self'),legacy.estimatedPensionMonthlyFor(input,'self'));
 assert.equal(healthInsuranceYearly({earnedIncome:0,pensionIncome:2000,houseValue:50000}),legacy.healthInsuranceYearly({earnedIncome:0,pensionIncome:2000,houseValue:50000}));
});


test('explicit scheduled-repayment and auto-home fallback mode preserves legacy results',()=>{
 const input=normalizeInput({...KR_DEFAULTS,mortgagePriority:'scheduled',allowAutoHousingConversion:true});
 assertLegacyParity(input,input);
});
test('the frozen v6 model has not been edited',()=>{
 const source=readFileSync(new URL('../../src/model/archive/v6.js',import.meta.url),'utf8').replaceAll('\r\n','\n');
 assert.equal(createHash('sha256').update(source).digest('hex'),'525fd99f4407f278c7a09c86c912297813a9cf829f8da29b70bd193e29190382');
});
