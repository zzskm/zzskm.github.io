import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { CURRENT_YEAR } from '../../src/model/assumptions.js';
import { normalizeInput } from '../../src/state/migration.js';
import { applyInputPatch } from '../../src/state/inputUpdates.js';
import { currentMonth, rollForwardAges, withBalanceMonth } from '../../src/state/planYear.js';
import { loadInitial, LS_KEY } from '../../src/state/scenarioStore.js';
import { parseBackup, serializeBackup } from '../../src/state/backup.js';

const base=normalizeInput({...KR_DEFAULTS,balanceMonth:3});
test('changing a balance moves its month to now, other edits leave it',()=>{
 for(const key of ['savingsBalance','investmentBalance','mortgageBalance']){
  const next=applyInputPatch(base,{[key]:base[key]+500},{month:9});
  assert.equal(next.balanceMonth,9,key);assert.equal(next._sources.balanceMonth,undefined);
  assert.equal(applyInputPatch(base,{[key]:base[key]},{month:9}).balanceMonth,3,`${key} unchanged`);
 }
 for(const patch of [{currentAge:41},{workingLivingCost:250},{selfCurrentSalary:4000},{housePrice:40000},{monthlyMortgagePayment:90},{retireAge:62}])assert.equal(applyInputPatch(base,patch,{month:9}).balanceMonth,3,JSON.stringify(patch));
 // Going back to the default balance is a new balance too.
 const custom=normalizeInput({...base,savingsBalance:9000});
 assert.equal(applyInputPatch(custom,{savingsBalance:KR_DEFAULTS.savingsBalance},{source:'default',month:9}).balanceMonth,9);
 assert.equal(withBalanceMonth(base,{savingsBalance:1,balanceMonth:2},12).balanceMonth,12);
});
test('a plan without a usable month counts the whole year',()=>{
 const {balanceMonth:_,...old}=base;
 for(const balanceMonth of [undefined,null,0,13,2.5,'5'])assert.equal(normalizeInput({...old,balanceMonth}).balanceMonth,1);
 const stored={getItem:k=>k===LS_KEY?JSON.stringify({scenarios:[{id:'s',name:'예전',input:old}],activeId:'s'}):null};
 assert.equal(loadInitial(stored,2026,12).scenarios[0].input.balanceMonth,1);
});
test('a new plan starts in this month and backups keep the month',()=>{
 assert.equal(loadInitial({getItem:()=>null},2026,12).scenarios[0].input.balanceMonth,12);
 const text=serializeBackup([{id:'a',name:'계획',input:base}],'a');
 assert.equal(parseBackup(text,CURRENT_YEAR).scenarios[0].input.balanceMonth,3);
 assert.equal(parseBackup(text,CURRENT_YEAR+1).scenarios[0].input.balanceMonth,1);
});
test('a new year starts at January, the same year keeps the month',()=>{
 assert.equal(rollForwardAges({...base,asOfYear:2026},2026).input.balanceMonth,3);
 for(const year of [2027,2029])assert.equal(rollForwardAges({...base,asOfYear:2026},year).input.balanceMonth,1);
});
test('a tab left open over New Year stays in the December of its year',()=>{
 for(const [month,expected] of [[0,1],[6,7],[11,12]])assert.equal(currentMonth(new Date(CURRENT_YEAR,month,15)),expected);
 assert.equal(currentMonth(new Date(CURRENT_YEAR+1,0,2)),12);
});
