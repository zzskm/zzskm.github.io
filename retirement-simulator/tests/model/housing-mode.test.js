import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { applyInputPatch } from '../../src/state/inputUpdates.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { runMonteCarlo } from '../../src/model/monteCarlo.js';
import { validateInput } from '../../src/model/validation.js';
import { quickBudgetBreakdown } from '../../src/components/quickEntry.js';
import { buildCandidates } from '../../src/insights/candidates.js';
import { parseBackup, serializeBackup } from '../../src/state/backup.js';

const owner=normalizeInput({...KR_DEFAULTS,housePrice:80000,mortgageBalance:30000,monthlyMortgagePayment:150,downsizeEnabled:true,downsizeAge:70});
const clean={own:{deposit:0,monthlyRent:0},
 jeonse:{housePrice:0,hasMortgage:false,mortgageBalance:0,monthlyMortgagePayment:0,downsizeEnabled:false,monthlyRent:0},
 monthly_rent:{housePrice:0,hasMortgage:false,mortgageBalance:0,monthlyMortgagePayment:0,downsizeEnabled:false}};

test('switching the housing type back restores every entered value',()=>{
 let input=applyInputPatch(owner,{housingMode:'jeonse'});
 input=applyInputPatch(input,{deposit:40000});
 input=applyInputPatch(input,{housingMode:'monthly_rent'});
 input=applyInputPatch(input,{monthlyRent:90});
 const own=applyInputPatch(input,{housingMode:'own'});
 for(const key of ['housePrice','hasMortgage','mortgageBalance','monthlyMortgagePayment','downsizeEnabled'])assert.equal(own[key],owner[key],key);
 assert.equal(own.deposit,40000);assert.equal(own.monthlyRent,90);
 const debtFree=applyInputPatch(applyInputPatch(owner,{hasMortgage:false}),{hasMortgage:true});
 assert.equal(debtFree.mortgageBalance,30000);assert.equal(debtFree.monthlyMortgagePayment,150);
 assert.deepEqual(parseBackup(serializeBackup([{id:'s',name:'전환',input:own}],'s')).scenarios[0].input,own);
});
for(const housingMode of ['own','jeonse','monthly_rent']){
 test(`values kept for other housing types never reach the ${housingMode} projection`,()=>{
  // Low assets make the basic pension and health insurance sensitive to stray property values.
  const common={...KR_DEFAULTS,housingMode,savingsBalance:1000,investmentBalance:1000,housePrice:20000,mortgageBalance:5000,monthlyMortgagePayment:50,downsizeEnabled:true,downsizeAge:70,deposit:30000,monthlyRent:70};
  const mixed=normalizeInput(common),only=normalizeInput({...common,...clean[housingMode]});
  assert.deepEqual(calculateScenario(mixed),calculateScenario(only));
  assert.deepEqual(runMonteCarlo(mixed,undefined,{runs:20}),runMonteCarlo(only,undefined,{runs:20}));
  assert.deepEqual(validateInput(mixed),validateInput(only));
  assert.deepEqual(quickBudgetBreakdown(mixed),quickBudgetBreakdown(only));
  assert.deepEqual(buildCandidates(mixed),buildCandidates(only));
  const row=calculateScenario(mixed).yearlyAssetFlow[0];
  assert.equal(row.deposit>0,housingMode!=='own');assert.equal(row.houseValue>0,housingMode==='own');assert.equal(row.rentMonthlyOut>0,housingMode==='monthly_rent');
 });
}
test('an automatic move from jeonse to rent ignores a rent kept from another housing type',()=>{
 const input=normalizeInput({...KR_DEFAULTS,housingMode:'jeonse',deposit:20000,savingsBalance:0,investmentBalance:0,allowAutoHousingConversion:true,bridgeLivingCost:400,monthlyRent:20});
 assert.deepEqual(calculateScenario(input),calculateScenario({...input,monthlyRent:0}));
});
