import test from 'node:test';
import assert from 'node:assert/strict';
import { ASSUMPTIONS } from '../../src/model/assumptions.js';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { rollForwardAges } from '../../src/state/planYear.js';
import { firstYearShare } from '../../src/model/effectiveInput.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { runMonteCarlo } from '../../src/model/monteCarlo.js';
import { runScenarioBand } from '../../src/model/scenarios.js';
import { createHouseholdPresetInput, HOUSEHOLD_PRESETS } from '../../src/features/comparison/householdPresets.js';

const plan=patch=>normalizeInput({...KR_DEFAULTS,...patch});
const run=(patch,year=2026)=>calculateScenario(plan(patch),undefined,ASSUMPTIONS,{year});
const near=(actual,expected,tolerance=1,message='')=>assert.ok(Math.abs(actual-expected)<=tolerance,`${message} ${actual} ≠ ${expected}`);
const MONTHS=[[1,1],[7,6/12],[12,1/12]];
// One worker with round numbers: 200 in, 100 out every month.
const simple={currentAge:40,retireAge:60,spouseEnabled:false,children:[],selfCurrentSalary:2400,workingLivingCost:100,monthlyAddSaving:0,dcContributionEnabled:false,housingMaintenance:0,hasMortgage:false,housePrice:0,
 savingsBalance:1000,investmentBalance:0,applyMedicalCost:false,careEnabled:false};

test('the share counts the balance month itself, and a plan without a month has a whole year',()=>{
 for(const [month,share] of MONTHS)assert.equal(firstYearShare({balanceMonth:month}),share);
 for(const balanceMonth of [undefined,null,0,13,6.5,'7'])assert.equal(firstYearShare({balanceMonth}),1);
 const {balanceMonth:_,...old}=KR_DEFAULTS;
 assert.deepEqual(calculateScenario(old,undefined,ASSUMPTIONS,{year:2026}),run({}));
});
test('money in and out of the first year covers only the months left, later years are whole',()=>{
 for(const [balanceMonth,share] of MONTHS){
  const [first,second]=run({...simple,balanceMonth,savingsReturnRate:0,inflationRate:0,salaryGrowthRate:0}).yearlyAssetFlow;
  near(first.financialAssets,1000+1200*share);
  near(second.financialAssets-first.financialAssets,1200,15);   // the 2027 contribution rise takes a little pay
 }
});
test('returns, prices, home values and loan interest cover the same months',()=>{
 for(const [balanceMonth,share] of MONTHS){
  const still={...simple,balanceMonth,selfCurrentSalary:0,workingLivingCost:0,investmentBalance:10000,savingsBalance:10000,investmentReturnRate:6,savingsReturnRate:3,inflationRate:2.5,
   housePrice:30000,houseInflationRate:4,hasMortgage:true,mortgageBalance:12000,mortgageRate:4,monthlyMortgagePayment:0,selfNpInputMode:'manual'};
  const [y,next]=run(still).yearlyAssetFlow;
  near(y.financialInvestments,10000*(1.06/1.025)**share);near(y.financialSavings,10000*(1.03/1.025)**share);
  near(y.houseValue,30000*(1.04/1.025)**share);near(y.mortgage,12000*(1.04/1.025)**share);
  near(next.houseValue,30000*(1.04/1.025)**(share+1));near(next.mortgage,12000*(1.04/1.025)**(share+1));
  // 100 a month in today's money of this year, then the balance in year-end money.
  near(run({...still,savingsBalance:10000,monthlyMortgagePayment:100}).yearlyAssetFlow[0].mortgage,(12000*1.04**share-1200*share)/1.025**share);
 }
});
test('monthly amounts of the first year stay monthly amounts',()=>{
 const variants=[{},{monthlyMortgagePayment:120,mortgagePriority:'buffered'},{housingMode:'monthly_rent',monthlyRent:60,deposit:1000},
  {currentAge:67,retireAge:60,spouseCurrentAge:68,children:[],savingsBalance:3000,postRetireSideIncome:50,homePensionEnabled:true,homePensionAge:67},
  {currentAge:62,retireAge:60,selfPensionStartAge:65,postRetireSideIncome:150,children:[],mortgagePriority:'scheduled'}];
 for(const patch of variants){
  const full=run({...patch,balanceMonth:1}).yearlyAssetFlow[0];
  for(const balanceMonth of [7,12]){
   const y=run({...patch,balanceMonth}).yearlyAssetFlow[0];
   for(const key of Object.keys(full).filter(k=>/Monthly/.test(k)&&!['mortgageExtraMonthly','mortgageMonthly','cashflowMonthly'].includes(k)))near(y[key],full[key],1,`${key} ${balanceMonth}`);
   if(patch.mortgagePriority==='scheduled'||!patch.currentAge){near(y.mortgageMonthly,full.mortgageMonthly,1);near(y.cashflowMonthly,full.cashflowMonthly,2);}
  }
 }
});
test('net worth changes by the money that came in, whatever the month',()=>{
 for(const balanceMonth of [1,4,7,12]){
  const flat={inflationRate:0,investmentReturnRate:0,savingsReturnRate:0,houseInflationRate:0,mortgageRate:0,salaryGrowthRate:0,dcContributionEnabled:false,balanceMonth},input=plan(flat);
  const y=run(flat).yearlyAssetFlow[0],start=input.savingsBalance+input.investmentBalance+input.housePrice-input.mortgageBalance;
  near(y.netWorth-start,(y.cashflowMonthly+y.extraSavingMonthly+y.mortgageMonthly)*(13-balanceMonth),13-balanceMonth);
 }
});
test('December is close to the same balances a year later, and July lies between',()=>{
 const patches=[{},...HOUSEHOLD_PRESETS.map(p=>createHouseholdPresetInput(p.id))];
 for(const patch of patches){
  const end=(p,year=2026)=>calculateScenario(normalizeInput(p),undefined,ASSUMPTIONS,{year}).totalAssetsAtRetirement;
  const base=plan(patch),jan=end({...base,balanceMonth:1}),jul=end({...base,balanceMonth:7}),dec=end({...base,balanceMonth:12}),older=end({...base,currentAge:base.currentAge+1,spouseCurrentAge:base.spouseCurrentAge+1,balanceMonth:1},2027);
  assert.ok(jan>jul&&jul>dec&&jul>older,[jan,jul,dec,older].join());
  // Not exactly a twelfth: the later plan takes the entered pay as already net of the 2027 contribution rate.
  assert.ok(Math.abs(dec-older)<(jan-older)*0.2,[jan,jul,dec,older].join());
 }
});
test('a plan opened in 2027 starts a whole new year',()=>{
 const saved=plan({balanceMonth:12,asOfYear:2026}),{input}=rollForwardAges(saved,2027);
 assert.equal(input.balanceMonth,1);
 assert.deepEqual(calculateScenario(input,undefined,ASSUMPTIONS,{year:2027}),run({currentAge:41,spouseCurrentAge:39,balanceMonth:1},2027));
 for(const [balanceMonth] of MONTHS)assert.equal(run({balanceMonth},2027).yearlyAssetFlow[0].year,2027);
});
test('random returns spread by the length of the first year',()=>{
 for(const [balanceMonth,share] of MONTHS){
  const once=plan({...simple,balanceMonth,selfCurrentSalary:0,workingLivingCost:0,savingsBalance:0,investmentBalance:100000,selfLifeExpectancy:40,inflationRate:0,returnVolatility:12});
  const mc=runMonteCarlo(once,ASSUMPTIONS,{year:2026}),sigma=Math.sqrt(Math.log(1+(0.12/1.06)**2));
  near(mc.p50Final,100000*1.06**share,1500*Math.sqrt(share));
  near(Math.log(mc.p90Final/mc.p10Final)/(2*1.2816*sigma*Math.sqrt(share)),1,0.08);
 }
});
test('a market shock that starts now keeps its size in a short first year',()=>{
 const retired={currentAge:65,retireAge:60,spouseEnabled:false,children:[],savingsBalance:0,investmentBalance:100000,inflationRate:0,investmentReturnRate:6,bridgeLivingCost:0,retirementLivingCost:0,selfNpInputMode:'manual',selfNpManualMonthly:0,
  applyMedicalCost:false,careEnabled:false,applyHealthInsurance:false,applyBasicPension:false,housingMaintenance:0,hasMortgage:false,stressTest:'2008'};
 for(const [balanceMonth,share] of MONTHS){
  const input=plan({...retired,balanceMonth}),shock=runScenarioBand(input,undefined,{year:2026}).sequenceShock;
  near(shock.yearlyAssetFlow[0].financialInvestments,100000*(1.06**share-0.30));
  assert.deepEqual(shock,calculateScenario({...input,projectionStress:true},undefined,ASSUMPTIONS,{year:2026}));
  const mc=runMonteCarlo({...input,projectionStress:true,returnVolatility:0},ASSUMPTIONS,{year:2026,runs:3});
  assert.equal(mc.p50Final,shock.yearlyAssetFlow.at(-1).financialAssets);
 }
});
