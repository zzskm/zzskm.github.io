import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { validateInput } from '../../src/model/validation.js';
import { normalizeInput } from '../../src/state/migration.js';
import { SECTION_FIELDS } from '../../src/state/sections.js';
import { HOUSEHOLD_PRESETS, createHouseholdPresetInput } from '../../src/features/comparison/householdPresets.js';
import { cannotCalculate, inputProblems, leftWrong } from '../../src/insights/inputProblems.js';
import { withUnit } from '../../src/utils/formatting.js';
import { parseNumericDraft } from '../../src/utils/units.js';

const plan=patch=>normalizeInput({...KR_DEFAULTS,...patch});
const CASES=[
 [{retireAge:75,selfLifeExpectancy:70},'stop','selfLifeExpectancy',/퇴직 나이\(75세\)보다 많아야 합니다\. 지금은 70세/],
 [{currentAge:72,retireAge:60,selfLifeExpectancy:71},'stop','selfLifeExpectancy',/현재 나이\(72세\)보다/],
 [{spouseCurrentAge:75,spouseLifeExpectancy:75},'stop','spouseLifeExpectancy',/배우자 계획 수명/],
 [{monthlyMortgagePayment:0},'doubt','monthlyMortgagePayment',/0원/],
 [{monthlyMortgagePayment:10},'doubt','monthlyMortgagePayment',/이자보다 적어/],
 [{housingMode:'jeonse',deposit:0},'doubt','deposit',/전세인데 보증금이 0원/],
 [{selfPensionStartAge:55},'doubt','selfPensionStartAge',/60세보다 일찍/],
 [{mortgageBalance:29000,monthlyMortgagePayment:200},'note','mortgageBalance',/90%/],
 [{savingsBalance:0,investmentBalance:0,selfCurrentSalary:0},'note','savingsBalance',/모두 0원/],
 [{investmentReturnRate:2.5},'note','investmentReturnRate',/물가 상승률\(2\.5%\)보다 높지 않아/],
];
test('a wrong value left in a field says which value the result is for',()=>{
 assert.deepEqual([[60,'세'],[2000,'만원'],[12345,'만원'],[200,'만원/월'],[6.5,'%'],[1.5,'×'],[0.6,''],[2018,'년']].map(([v,unit])=>withUnit(v,unit)),['60세','2,000만원','12,345만원','월 200만원','6.5%','1.5배','0.6','2018년']);
 const range=(max,unit)=>parseNumericDraft('99999',{min:1900,max,unit}).error;assert.equal(range(2026,'년'),'1900~2026 사이로 넣어 주세요.');assert.equal(range(3000,'만원'),'1,900~3,000 사이로 넣어 주세요.');   // a year has no comma
 const [age,pay]=leftWrong({retireAge:{label:'퇴직 나이',used:'60세'},'본인 소득':{label:'본인 소득',used:'3,600만원'}});
 assert.deepEqual([age.field,age.label,age.text],['retireAge','퇴직 나이','‘퇴직 나이’ 칸의 값이 잘못됐습니다. 아래 결과는 60세일 때입니다.']);
 assert.equal(pay.field,'본인 소득');assert.deepEqual(leftWrong({}),[]);
});
test('every contradiction names the field to change, in plain words',()=>{
 const fields=Object.values(SECTION_FIELDS).flat();
 for(const [patch,kind,field,text] of CASES){
  const [first]=inputProblems(plan(patch));
  assert.deepEqual([first.kind,first.field],[kind,field],JSON.stringify(patch));assert.match(first.text,text);
  assert.ok(fields.includes(field));assert.ok(first.label);assert.equal(cannotCalculate(plan(patch)),kind==='stop');
 }
});
test('whatever the model calls an error stops the result, and each of its checks has words here',()=>{
 for(const [patch] of CASES)assert.equal(cannotCalculate(plan(patch)),validateInput(plan(patch)).some(w=>w.level==='error'));
 const both=inputProblems(plan({retireAge:75,selfLifeExpectancy:70,monthlyMortgagePayment:0}));
 assert.deepEqual(both.map(p=>p.kind),['stop','doubt']);
});
test('normal plans have nothing to check: defaults, household examples, retiring after the pension starts',()=>{
 for(const input of [plan({}),plan({retireAge:67}),...HOUSEHOLD_PRESETS.map(p=>createHouseholdPresetInput(p.id))])assert.deepEqual(inputProblems(input),[]);
});
