import test from 'node:test';
import assert from 'node:assert/strict';
import { ASSUMPTIONS } from '../../src/model/assumptions.js';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';

// A retired couple with little else, so that both would qualify by income.
const base={currentAge:67,retireAge:60,spouseCurrentAge:62,spouseRetireAge:55,children:[],hasMortgage:false,housePrice:0,savingsBalance:5000,investmentBalance:0,
 selfNpInputMode:'manual',selfNpManualMonthly:30,spouseNpInputMode:'manual',spouseNpManualMonthly:0};
const run=patch=>calculateScenario(normalizeInput({...KR_DEFAULTS,...base,...patch}),undefined,ASSUMPTIONS,{year:2026}).yearlyAssetFlow;
const monthly=(rows,age)=>rows.find(y=>y.age===age).basicPensionMonthly;
const {monthlyFull,incomeThresholdSingle,incomeThresholdCouple}=ASSUMPTIONS.krPolicy.basicPension;

test('the couple reduction starts only when both are old enough to receive it',()=>{
 const rows=run({});
 for(const age of [67,69])assert.equal(monthly(rows,age),Math.round(monthlyFull));       // spouse 62~64
 for(const age of [70,80])assert.equal(monthly(rows,age),Math.round(monthlyFull*0.8*2)); // spouse 65+
 // The same the other way round: only the spouse is 65.
 const spouse=run({currentAge:62,spouseCurrentAge:67});
 assert.equal(monthly(spouse,64),Math.round(monthlyFull));assert.equal(monthly(spouse,65),Math.round(monthlyFull*0.8*2));
});
test('one person left alone gets the full amount',()=>{
 assert.equal(monthly(run({spouseCurrentAge:67,spouseLifeExpectancy:75}),80),Math.round(monthlyFull));
 assert.equal(monthly(run({spouseEnabled:false}),70),Math.round(monthlyFull));
});
test('a couple is measured against the couple limit even while only one is 65',()=>{
 // Income between the two limits: refused when single, paid to the older one in a couple.
 const pension=(incomeThresholdSingle+incomeThresholdCouple)/2,rich={selfNpManualMonthly:pension,savingsBalance:2000};
 assert.equal(monthly(run(rich),67),Math.round(monthlyFull*0.5));   // halved for the large national pension, not for the couple
 assert.equal(monthly(run({...rich,spouseEnabled:false}),67),0);
});
