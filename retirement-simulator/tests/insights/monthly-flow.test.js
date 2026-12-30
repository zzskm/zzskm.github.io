import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { CURRENT_YEAR } from '../../src/model/assumptions.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { INCOME, EXPENSE, groupMonthlyFlow, ageBands, planEvents } from '../../src/features/results/monthlyFlow.js';

const setup=patch=>{const input=normalizeInput({...KR_DEFAULTS,children:[{id:'c',birthYear:CURRENT_YEAR-8}],...patch}),result=calculateScenario(input);return {input,result};};
const plans=[{},{homePensionEnabled:true},{housingMode:'jeonse',deposit:20000},{housingMode:'monthly_rent',deposit:3000,monthlyRent:70},{postRetireSideIncome:100,retireAge:55},{retireAge:68},{currentAge:70,retireAge:60,spouseEnabled:false,children:[]},{mortgagePriority:'buffered',monthlyMortgagePayment:40}];

test('the groups cover every income and expense of the model',()=>{
 assert.deepEqual([INCOME.length,EXPENSE.length],[3,4]);
 for(const patch of plans)for(const y of setup(patch).result.yearlyAssetFlow){
  const g=groupMonthlyFlow(y);
  assert.equal(g.income-g.expense,g.net);
  // The model rounds each item, so the sum may differ by a few 만원.
  assert.ok(Math.abs(g.net-(y.cashflowMonthly+y.extraSavingMonthly))<=5,`${JSON.stringify(patch)} ${y.age}`);
 }
});
test('the home pension counts as pension income',()=>{
 const {result}=setup({homePensionEnabled:true}),y=result.yearlyAssetFlow.find(r=>r.homePensionMonthly>0);
 assert.equal(groupMonthlyFlow(y).pension,y.selfPensionMonthly+y.spousePensionMonthly+y.basicPensionMonthly+y.homePensionMonthly);
});
test('stretches follow the plan and cover every year once',()=>{
 const ranges=patch=>{const {input,result}=setup(patch);return ageBands(input,result).map(b=>[b.from,b.to,b.label]);};
 assert.deepEqual(ranges({}),[[40,59,'일하는 동안'],[60,64,'연금 받기 전'],[65,74,'연금 받는 동안'],[75,88,'생활비를 줄인 뒤'],[89,92,'간병비가 드는 때']]);
 assert.deepEqual(ranges({lateLifeSpendingCut:0,careEnabled:false}).at(-1),[65,92,'연금 받는 동안']);
 assert.deepEqual(ranges({retireAge:68}).slice(0,3),[[40,64,'일하는 동안'],[65,67,'일하면서 연금'],[68,74,'연금 받는 동안']]);
 assert.equal(ranges({currentAge:70,retireAge:60,spouseEnabled:false,children:[]})[0][2],'연금 받는 동안');
 for(const patch of plans){
  const {input,result}=setup(patch),bands=ageBands(input,result);
  assert.deepEqual(bands.flatMap(b=>Array.from({length:b.to-b.from+1},(_,n)=>b.from+n)),result.yearlyAssetFlow.map(y=>y.age));
  for(const b of bands)assert.equal(b.income-b.expense,b.net);
  assert.deepEqual(bands.flatMap(b=>b.events),planEvents(input,result));
 }
});
test('events are listed by age and past ones are left out',()=>{
 const {input,result}=setup({}),events=planEvents(input,result),text=events.map(e=>`${e.age} ${e.label}`);
 assert.deepEqual(events.map(e=>e.age),events.map(e=>e.age).sort((a,b)=>a-b));
 for(const e of ['57 대출 다 갚음','60 퇴직','60 배우자 퇴직','65 국민연금 시작','67 배우자 국민연금 시작','89 본인 간병 시작','91 배우자 간병 시작'])assert.ok(text.includes(e),e);
 assert.equal(text.at(-1),'92 계획의 끝(배우자 90세)');assert.ok(!planEvents(...Object.values(setup({spouseCurrentAge:45}))).some(e=>/끝/.test(e.label)));   // only when it is not the age entered
 const past=setup({currentAge:70,retireAge:60,spouseEnabled:false,children:[]});
 assert.ok(!planEvents(past.input,past.result).some(e=>/퇴직|국민연금/.test(e.label)));
 assert.deepEqual(planEvents(past.input,past.result).filter(e=>/간병/.test(e.label)),[{age:89,label:'간병 시작',flag:'간병'}]);   // living alone, there is nobody to tell apart
 const care=patch=>{const {input,result}=setup(patch);return [planEvents(input,result).filter(e=>/간병/.test(e.label)),result.yearlyAssetFlow.find(y=>y.careMonthly>0)?.age];};
 for(const patch of [{},{spouseCurrentAge:45},{careYears:4},{selfLifeExpectancy:80}]){const [events,first]=care(patch);assert.equal(events.length,2);assert.equal(events[0].age,first);}
 for(const patch of [{careEnabled:false},{careYears:0},{careMonthlyCost:0}])assert.deepEqual(care(patch),[[],undefined]);
});
