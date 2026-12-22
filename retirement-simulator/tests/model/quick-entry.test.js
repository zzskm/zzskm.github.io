import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { CURRENT_YEAR } from '../../src/model/assumptions.js';
import { resizeChildren, currentChildCostMonthly, monthlyBudget } from '../../src/components/quickEntry.js';

test('child count adjustment retains birth years and adds explicit newborn placeholders',()=>{
 const existing=[{id:'first',birthYear:2017}];
 const grown=resizeChildren(existing,3,2026);
 assert.equal(grown[0],existing[0]);
 assert.deepEqual(grown.map(x=>x.birthYear),[2017,2026,2026]);
 assert.equal(resizeChildren(grown,1,2026).length,1);
 assert.equal(resizeChildren(existing,20,2026).length,5);
});
test('the monthly budget adds child, home and loan costs once and compares them with the income',()=>{
 const own={...KR_DEFAULTS,workingLivingCost:300,children:[{id:'a',birthYear:CURRENT_YEAR-8},{id:'b',birthYear:CURRENT_YEAR-3}],
  childCostMultiplier:1.2,housingMode:'own',hasMortgage:true,monthlyMortgagePayment:120,housingMaintenance:28,
  selfCurrentSalary:6000,spouseEnabled:true,spouseCurrentSalary:1200};
 const b=monthlyBudget(own);
 assert.equal(b.children,156);assert.equal(currentChildCostMonthly(own),156);
 assert.equal(b.housing,148);assert.equal(b.total,604);assert.equal(b.income,600);assert.equal(b.left,-4);
 assert.equal(monthlyBudget({...own,spouseEnabled:false}).income,500);
 assert.equal(monthlyBudget({...own,housingMode:'monthly_rent',monthlyRent:80}).housing,108);
});
