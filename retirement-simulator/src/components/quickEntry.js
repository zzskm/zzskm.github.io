import { CURRENT_YEAR } from '../model/assumptions.js';
import { childCostAt } from '../model/cashflow.js';

// Keep existing birth years. Newly added children start as newborns until the
// user supplies a birth year; the UI makes this placeholder explicit.
export function resizeChildren(children = [], count, year = CURRENT_YEAR) {
 const safe = Math.max(0, Math.min(5, Math.trunc(Number(count) || 0)));
 return Array.from({length:safe},(_,index)=>children[index] ?? {
  id:`quick-child-${index+1}`,birthYear:year,
 });
}

export function currentChildCostMonthly(input, year = CURRENT_YEAR) {
 const mult = input.childCostMultiplier ?? 1;
 return (input.children ?? []).reduce((sum,c) =>
  sum + childCostAt(year - c.birthYear) * mult,0);
}

// This month's money as shown under the living cost. Medical costs, taxes and health
// insurance are additional simulation assumptions and are not part of it.
export function monthlyBudget(input) {
 const living = input.workingLivingCost ?? 0;
 const children = currentChildCostMonthly(input);
 const loan = input.housingMode === 'own' && input.hasMortgage ? input.monthlyMortgagePayment ?? 0 : 0;
 const rent = input.housingMode === 'monthly_rent' ? input.monthlyRent ?? 0 : 0;
 const housing = (input.housingMaintenance ?? 0) + loan + rent, total = living + children + housing;
 const income = ((input.selfCurrentSalary ?? 0) + (input.spouseEnabled ? input.spouseCurrentSalary ?? 0 : 0)) / 12;
 return {living,children,housing,total,income,left:income-total};
}
