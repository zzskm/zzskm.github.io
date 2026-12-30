import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { ASSUMPTIONS } from '../../src/model/assumptions.js';
import { normalizeInput } from '../../src/state/migration.js';
import { parseBackup, serializeBackup } from '../../src/state/backup.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { runMonteCarlo } from '../../src/model/monteCarlo.js';
import { hasSideWork } from '../../src/model/effectiveInput.js';
import { buildCandidates } from '../../src/insights/candidates.js';
import { findRework, reworkCases, reworkSummary } from '../../src/insights/rework.js';
import { chanceScope, mcVerdict } from '../../src/insights/conclusion.js';
import { ageBands, planEvents } from '../../src/features/results/monthlyFlow.js';

const YEAR={year:2026};
const plan=patch=>normalizeInput({...KR_DEFAULTS,...patch});
const run=input=>calculateScenario(input,undefined,undefined,YEAR);
const paidAges=input=>run(input).yearlyAssetFlow.filter(y=>y.bridgeSideMonthly>0).map(y=>y.age);
const span=(from,to)=>Array.from({length:to-from+1},(_,n)=>from+n);

test('income after retirement lasts until the chosen age, also after the pension has started',()=>{
 assert.deepEqual(paidAges(plan({postRetireSideIncome:100,postRetireWorkUntilAge:70})),span(60,69));
 assert.deepEqual(paidAges(plan({postRetireSideIncome:100,postRetireWorkUntilAge:62})),span(60,61));
 assert.deepEqual(paidAges(plan({retireAge:68,postRetireSideIncome:100,postRetireWorkUntilAge:72})),span(68,71));
 assert.deepEqual(paidAges(plan({postRetireSideIncome:100,postRetireWorkUntilAge:60})),[]);
 assert.deepEqual(paidAges(plan({currentAge:62,retireAge:58,postRetireSideIncome:100,postRetireWorkUntilAge:66})),span(62,65));
 assert.deepEqual(paidAges(plan({postRetireSideIncome:100,postRetireWorkUntilAge:95})).at(-1),90);   // ends with the planner's life
});
test('a plan that does not set the age follows the pension start, so stored plans keep their results',()=>{
 for(const patch of [{},{retireAge:55,postRetireSideIncome:150},{retireAge:68,postRetireSideIncome:150},{selfPensionStartAge:62,postRetireSideIncome:80}]){
  const input=plan(patch),{postRetireWorkUntilAge,...stored}=input;
  assert.equal(postRetireWorkUntilAge,null);assert.equal(normalizeInput(stored).postRetireWorkUntilAge,null);
  assert.deepEqual(run(stored),run(input));
  assert.deepEqual(run(input),run(plan({...patch,postRetireWorkUntilAge:input.selfPensionStartAge})));
 }
 assert.equal(runMonteCarlo(plan({children:[{id:'c',birthYear:2018}]}),ASSUMPTIONS,YEAR).successRate,65);
});
test('living costs still change at the pension start, and the income counts for insurance and the basic pension',()=>{
 const at=(input,age)=>run(input).yearlyAssetFlow.find(y=>y.age===age);
 const none=plan({savingsBalance:0,investmentBalance:0}),work=plan({savingsBalance:0,investmentBalance:0,postRetireSideIncome:400,postRetireWorkUntilAge:70});
 for(const age of [60,64,65,69])assert.equal(at(work,age).livingMonthly,at(none,age).livingMonthly);
 assert.equal(at(work,65).phase,'pension');
 assert.ok(at(work,66).healthInsMonthly>at(none,66).healthInsMonthly);assert.equal(at(work,70).healthInsMonthly,at(none,70).healthInsMonthly);
 assert.ok(at(none,66).basicPensionMonthly>0);assert.equal(at(work,66).basicPensionMonthly,0);
});
test('backups keep the age and refuse a broken one',()=>{
 const restore=value=>parseBackup(serializeBackup([{id:'s',name:'계획',input:{...plan({}),postRetireWorkUntilAge:value}}],'s')).scenarios[0].input.postRetireWorkUntilAge;
 assert.equal(restore(null),null);assert.equal(restore(70),70);
 for(const bad of ['70',70.5,20,150,{}])assert.throws(()=>restore(bad),/‘몇 세까지 일할지’/);
});
test('the age work ends is an event and starts a new stretch',()=>{
 const input=plan({postRetireSideIncome:100,postRetireWorkUntilAge:70}),result=run(input),bands=ageBands(input,result);
 assert.ok(planEvents(input,result).some(e=>e.age===70&&e.label==='퇴직 후 일 그만두기'));
 assert.deepEqual(bands.slice(1,4).map(b=>[b.from,b.to,b.label]),[[60,64,'퇴직 후 일하는 동안'],[65,69,'일하면서 연금'],[70,74,'연금 받는 동안']]);
 assert.equal(bands[2].other,100);assert.equal(bands[3].other,0);
 for(const patch of [{},{postRetireWorkUntilAge:70},{postRetireSideIncome:100,postRetireWorkUntilAge:60}]){
  const i=plan(patch);assert.equal(hasSideWork(i),false);assert.ok(!planEvents(i,run(i)).some(e=>/일 그만두기/.test(e.label)));
 }
});
test('the suggestion to earn more uses the chosen age',()=>{
 const side=patch=>buildCandidates(plan(patch)).filter(c=>c.group==='bridge');
 assert.equal(side({})[0].label,'퇴직 후 65세까지 월 25만원 벌기');
 assert.equal(side({postRetireSideIncome:100,postRetireWorkUntilAge:70})[0].label,'퇴직 후 70세까지 월 25만원 더 벌기');
 assert.equal(side({retireAge:68,postRetireWorkUntilAge:72}).length,3);assert.equal(side({retireAge:68}).length,0);
});
test('which retirement ages and end ages are compared',()=>{
 const cases=patch=>reworkCases(plan(patch)).map(c=>[c.retireAge,c.early,c.ends]);
 assert.deepEqual(cases({}),[[60,false,[65]],[55,true,[65]]]);
 assert.deepEqual(cases({postRetireWorkUntilAge:70}),[[60,false,[65,70]],[55,true,[65,70]]]);
 assert.deepEqual(cases({retireAge:55,postRetireWorkUntilAge:70}),[[55,false,[65,70]]]);
 assert.deepEqual(cases({currentAge:56,postRetireWorkUntilAge:70}),[[60,false,[65,70]]]);
 assert.deepEqual(cases({currentAge:66,retireAge:60,postRetireWorkUntilAge:70}),[[60,false,[70]]]);
 assert.deepEqual(cases({currentAge:70,retireAge:60,postRetireWorkUntilAge:70}),[]);
 assert.deepEqual(cases({retireAge:68}),[[55,true,[65]]]);
});
test('each amount is the smallest step that reaches its goal, and the plan made from it has that rate',()=>{
 const input=plan({retireAge:58,postRetireWorkUntilAge:70,children:[{id:'c',birthYear:2018}]}),before=JSON.stringify(input),base=runMonteCarlo(input).successRate;
 const [own,early]=findRework(input,base);
 assert.equal(JSON.stringify(input),before);
 assert.equal(own.rate,base);assert.equal(early.rate,runMonteCarlo(plan({...input,retireAge:55})).successRate);
 for(const c of [own,early]){
  assert.deepEqual(c.rows.map(r=>r.goal),[70,80,90].filter(g=>g>c.rate));
  for(const row of c.rows)for(const o of row.options){
   const made=normalizeInput({...input,...o.patch});
   assert.equal(made.retireAge,c.retireAge);assert.equal(made.spouseRetireAge,input.spouseRetireAge);assert.equal(made.postRetireWorkUntilAge,o.end);
   assert.equal(o.income%10,0);assert.equal(runMonteCarlo(made).successRate,o.rate);
   assert.ok(o.rate>=row.goal);assert.ok(runMonteCarlo({...made,postRetireSideIncome:o.income-10}).successRate<row.goal);
  }
 }
});
test('the one-line answer of the work card says what its table says and promises nothing more',()=>{
 const row=(goal,...incomes)=>({goal,options:incomes.map((income,n)=>({end:[65,70][n],income}))}),own=(...rows)=>({retireAge:60,early:false,rows}),early=(...rows)=>({retireAge:55,early:true,rows});
 assert.equal(reworkSummary([own(row(70,100),row(80,180),row(90,280)),early(row(70,270))]),'65세까지 월 약 100~280만원을 벌면 성공확률이 70~90%로 오릅니다.');
 assert.equal(reworkSummary([own(row(90,180))],100),'65세까지 월 약 180만원(지금 넣은 100만원 포함)을 벌면 성공확률이 90%로 오릅니다.');
 assert.equal(reworkSummary([own(row(70,400,250),row(80,null,300),row(90,null,null))]),'65세까지 월 약 400만원을 벌면 성공확률이 70%로 오릅니다.');
 assert.equal(reworkSummary([own(row(70,null,450),row(80,null,null))]),'70세까지 월 약 450만원을 벌면 성공확률이 70%로 오릅니다.');
 assert.equal(reworkSummary([own(row(70,null))]),'월 500만원을 벌어도 성공확률이 70%가 되지 않습니다.');
 // With every goal passed, or no years left to work, it answers for leaving at 55 instead.
 for(const cases of [[own(),early(row(80,230),row(90,340))],[early(row(80,230),row(90,340))]])assert.equal(reworkSummary(cases),'55세에 퇴직하면 65세까지 월 약 230~340만원을 벌어야 성공확률이 80~90%가 됩니다.');
 assert.equal(reworkSummary([own(),early(row(70,null))]),'55세에 퇴직하면 월 500만원을 벌어도 성공확률이 70%가 되지 않습니다.');
 assert.equal(reworkSummary([own()]),'이미 성공확률 90% 이상입니다.');
 assert.equal(reworkSummary([own(),early()]),'이미 성공확률 90% 이상입니다. 55세에 퇴직해도 성공확률 90% 이상입니다.');
 assert.equal(reworkSummary([early()]),'55세에 퇴직해도 성공확률 90% 이상입니다.');
});
test('goals already passed are left out and impossible ones have no amount',()=>{
 const rich=plan({savingsBalance:300000}),[own]=findRework(rich,runMonteCarlo(rich).successRate);assert.deepEqual(own.rows,[]);
 const poor=plan({currentAge:62,retireAge:58,spouseEnabled:false,children:[],savingsBalance:0,investmentBalance:0,retirementLivingCost:600});
 const [none]=findRework(poor,runMonteCarlo(poor).successRate);
 assert.ok(none.rows.length>0&&none.rows.every(r=>r.options.every(o=>o.income===null&&!o.patch)));
});
test('the success rate says what it varies and whether the home was used',()=>{
 assert.match(chanceScope(plan({})),/^투자 수익률만 해마다 바꿔 보고.*집은 쓰지 않았습니다\.$/);
 for(const patch of [{homePensionEnabled:true},{downsizeEnabled:true},{allowAutoHousingConversion:true},{housingMode:'jeonse',deposit:20000}])assert.doesNotMatch(chanceScope(plan(patch)),/집은/);
 for(const patch of [{downsizeEnabled:true},{allowAutoHousingConversion:true}])assert.match(chanceScope(plan(patch)),/월세로 옮긴다고/);
 for(const rate of [100,95,94,90])assert.doesNotMatch(mcVerdict(rate).text,/안정|안전|확실/);
 assert.deepEqual([95,90,75,74].map(r=>mcVerdict(r).tone),['emerald','emerald','amber','red']);
 // One word per colour, so the words and the colour always say the same.
 assert.deepEqual([100,95,94,90,89,75,74,0].map(r=>mcVerdict(r).text),['높은 편','높은 편','높은 편','높은 편','경계','경계','위험','위험']);
});
