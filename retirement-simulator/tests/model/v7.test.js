import test from 'node:test';
import assert from 'node:assert/strict';
import { ASSUMPTIONS } from '../../src/model/assumptions.js';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { runMonteCarlo } from '../../src/model/monteCarlo.js';
import { autoNpYears, estimatedPensionMonthlyFor } from '../../src/model/pension.js';

// Every projection here starts in 2026 whatever the clock says, so the reference values never move.
const YEAR={year:2026};
const plan=patch=>normalizeInput({...KR_DEFAULTS,...patch});
const run=(patch,rate)=>calculateScenario(plan(patch),rate,ASSUMPTIONS,YEAR);
const at=(result,age)=>result.yearlyAssetFlow.find(y=>y.age===age);
const near=(actual,expected,tolerance,message)=>assert.ok(Math.abs(actual-expected)<=tolerance,`${message??''} ${actual} ≠ ${expected}`);
// One retired person with nothing but the item under test.
const alone={currentAge:70,retireAge:60,selfLifeExpectancy:90,spouseEnabled:false,children:[],hasMortgage:false,housePrice:0,housingMaintenance:0,
 savingsBalance:50000,investmentBalance:0,monthlyAddSaving:0,selfNpInputMode:'manual',selfNpManualMonthly:0,
 bridgeLivingCost:100,retirementLivingCost:100,lateLifeSpendingCut:0,applyMedicalCost:false,careEnabled:false,applyHealthInsurance:false,applyBasicPension:false};

test('v7 reference results',()=>{
 const base=run({});
 assert.equal(base.assumptionVersion,'kr-v7-2026-12');
 assert.deepEqual({depletionAge:base.depletionAge,atRetirement:base.totalAssetsAtRetirement,end:base.yearlyAssetFlow.at(-1).financialAssets,success:runMonteCarlo(plan({}),ASSUMPTIONS,YEAR).successRate},
  REFERENCE.default);
 const jeonse=run({housingMode:'jeonse',deposit:20000,retirementLivingCost:260});
 assert.deepEqual({depletionAge:jeonse.depletionAge,atRetirement:jeonse.totalAssetsAtRetirement,end:jeonse.yearlyAssetFlow.at(-1).financialAssets},REFERENCE.jeonse);
 const pension=run({homePensionEnabled:true,retirementLivingCost:260});
 assert.deepEqual({depletionAge:pension.depletionAge,atRetirement:pension.totalAssetsAtRetirement,end:pension.yearlyAssetFlow.at(-1).financialAssets},REFERENCE.pension);
});
const REFERENCE={
 // 2026-12-29: the basic pension is no longer cut for couples while only one of them is 65 (was 24943 · 75%, -18719, 23187).
 // Same day: pensions follow the average enrolment and wages until they start (was 25147 · 76%, -18531, 23392).
 default:{depletionAge:null,atRetirement:43429,end:15175,success:65},
 jeonse:{depletionAge:85,atRetirement:48068,end:-27362},
 pension:{depletionAge:null,atRetirement:43429,end:13203},
};

test('the entered living cost is used as it is and only the visible cut lowers it',()=>{
 const uncut=run({lateLifeSpendingCut:0});
 for(const age of [65,74,75,90])assert.equal(at(uncut,age).livingMonthly,200);
 const cut=run({lateLifeSpendingCut:20});
 assert.equal(at(cut,74).livingMonthly,200);assert.equal(at(cut,75).livingMonthly,160);
 // Someone who still works at 75 keeps the working budget.
 const late=run({retireAge:78,currentAge:70,spouseEnabled:false,workingLivingCost:210,lateLifeSpendingCut:20});
 assert.equal(at(late,75).livingMonthly,210);assert.equal(at(late,78).livingMonthly,160);
});
test('medical costs follow the average out-of-pocket table with a real increase',()=>{
 const r=calculateScenario(plan({...alone,applyMedicalCost:true}),undefined,ASSUMPTIONS,YEAR);
 near(at(r,70).medicalMonthly,17.5,0.5);
 near(at(r,80).medicalMonthly,19*1.015**10,0.5);   // 22.05
 near(at(calculateScenario(plan({...alone,applyMedicalCost:true,medicalCostMultiplier:2}),undefined,ASSUMPTIONS,YEAR),80).medicalMonthly,2*19*1.015**10,0.5);
});
test('care is charged per person only in the last years of life and can be turned off',()=>{
 const r=calculateScenario(plan({...alone,careEnabled:true,careYears:2,careMonthlyCost:90}),undefined,ASSUMPTIONS,YEAR);
 assert.equal(at(r,88).careMonthly,0);
 near(at(r,89).careMonthly,90*1.018**19,0.5);      // 126.3
 near(at(r,90).careMonthly,90*1.018**20,0.5);
 assert.equal(at(r,90).medicalMonthly,at(r,90).careMonthly);
 const couple=run({careEnabled:true,careYears:3,spouseCurrentAge:38}),off=run({careEnabled:false});
 assert.deepEqual(couple.yearlyAssetFlow.filter(y=>y.careMonthly>0).map(y=>y.age),[88,89,90,91,92]);   // the spouse is two years younger
 assert.ok(off.yearlyAssetFlow.every(y=>y.careMonthly===0));
 assert.equal(run({careYears:0}).yearlyAssetFlow.every(y=>y.careMonthly===0),true);
});
test('rent keeps up with prices, maintenance rises a little faster, at every age',()=>{
 const rent=run({housingMode:'monthly_rent',monthlyRent:60,deposit:1000,housingMaintenance:50});
 assert.ok(rent.yearlyAssetFlow.every(y=>y.rentMonthlyOut===60));
 near(at(rent,50).maintMonthlyOut,50*1.012**11,0.5);
 near(at(rent,90).maintMonthlyOut,50*1.012**51,0.5);
});
test('a jeonse deposit follows house prices and the raise is paid in cash',()=>{
 const flat=run({housingMode:'jeonse',deposit:20000,houseInflationRate:2.5,inflationRate:2.5,lateLifeSpendingCut:0});
 // Two years of 2.5% inflation: 20000 is worth 19036 and has to be brought back to 20000.
 near(at(flat,41).deposit,20000,1);
 near(at(flat,41).rentMonthlyOut*12,20000-20000/1.025**2,12);
 assert.equal(at(flat,42).rentMonthlyOut,0);
 const rising=run({housingMode:'jeonse',deposit:20000,houseInflationRate:4.5});
 assert.ok(at(rising,61).deposit>at(flat,61).deposit&&at(rising,61).financialAssets<at(flat,61).financialAssets);
});
test('the estimated pension is that of an average member and grows with wages until it starts',()=>{
 const at60=patch=>estimatedPensionMonthlyFor(plan({selfPensionStartAge:65,retireAge:60,...patch}),'self');
 near(at60({currentAge:64})/at60({currentAge:65}),1.01,1e-9);near(at60({currentAge:40})/at60({currentAge:65}),1.01**25,1e-9);
 assert.equal(at60({currentAge:70}),at60({currentAge:65}));   // already paid: only prices move it
 // Years typed in are used as they are, and so is an amount typed in.
 near(at60({currentAge:65,selfNpAutoMode:false,selfNpYears:36})/at60({currentAge:65}),36/24,1e-9);
 assert.equal(at60({selfNpInputMode:'manual',selfNpManualMonthly:90}),90);
});
test('contributions stop at 60 and follow the legal schedule',()=>{
 assert.equal(autoNpYears(60),24);assert.equal(autoNpYears(70),24);assert.equal(autoNpYears(50),17);
 // Gross 3,600 a year. 2033: the employee pays 6.5% instead of 4.75%, 63.0 more, of which 15% income tax (+10% local) comes back.
 const flat={salaryGrowthRate:2.5,inflationRate:2.5,spouseEnabled:false,children:[]};
 const r=run({...flat,retireAge:65}),salary=age=>at(r,age).selfSalaryMonthly;
 near((salary(40)-salary(47))*12,3600*0.0175*(1-0.15*1.1),12);
 assert.equal(salary(50),salary(47));
 assert.ok(salary(60)>salary(59),'no contribution after 60');
 near((salary(60)-salary(59))*12,3600*0.065*(1-0.15*1.1),12);
});
test('someone already past 60 keeps the take-home pay they entered',()=>{
 const r=run({currentAge:61,retireAge:65,selfCurrentSalary:3000,salaryGrowthRate:2.5,inflationRate:2.5,spouseCurrentAge:62,spouseRetireAge:65,spouseCurrentSalary:2400});
 for(const age of [61,63]){assert.equal(at(r,age).selfSalaryMonthly,250);}
 assert.equal(at(r,61).spouseSalaryMonthly,200);
});
test('a plan never improves with more spending and never worsens with more money',()=>{
 const last=patch=>run(patch).yearlyAssetFlow.at(-1).financialAssets,rate=patch=>runMonteCarlo(plan(patch),ASSUMPTIONS,{...YEAR,runs:200}).successRate;
 const worse=[['workingLivingCost',230],['bridgeLivingCost',250],['retirementLivingCost',240],['medicalCostMultiplier',1.5],['careYears',5],['careMonthlyCost',200],['housingMaintenance',35]];
 const better=[['savingsBalance',6000],['investmentBalance',4000],['selfCurrentSalary',3600],['lateLifeSpendingCut',25]];
 const end=last({}),success=rate({});
 for(const [key,value] of worse){assert.ok(last({[key]:value})<end,key);assert.ok(rate({[key]:value})<=success,key);}
 for(const [key,value] of better){assert.ok(last({[key]:value})>end,key);assert.ok(rate({[key]:value})>=success,key);}
});
