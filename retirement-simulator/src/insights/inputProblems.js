import { validateInput } from '../model/validation.js';
import { autoPensionStartAge } from '../model/pension.js';

// What does not fit together in the input, in the words of the screen, and the field to change.
// model/validation.js decides what is wrong. `kind`:
//  stop:  the result means nothing, so none is shown.
//  doubt: the result looks better than it is (a loan nobody repays, a home without rent or deposit), so it is never green.
//  note:  unusual but possible.
const PROBLEMS={
 life_exp:{kind:'stop',field:'selfLifeExpectancy',label:'계획 수명',text:i=>i.selfLifeExpectancy<=i.retireAge
  ?`계획 수명이 퇴직 나이(${i.retireAge}세)보다 많아야 합니다. 지금은 ${i.selfLifeExpectancy}세입니다.`
  :`계획 수명이 현재 나이(${i.currentAge}세)보다 많아야 합니다. 지금은 ${i.selfLifeExpectancy}세입니다.`},
 spouse_life:{kind:'stop',field:'spouseLifeExpectancy',label:'배우자 계획 수명',text:i=>`배우자 계획 수명이 현재 나이(${i.spouseCurrentAge}세)보다 많아야 합니다. 지금은 ${i.spouseLifeExpectancy}세입니다.`},
 mortgage:{kind:'doubt',field:'monthlyMortgagePayment',label:'매달 갚는 돈',text:()=>'대출이 남아 있는데 매달 갚는 돈이 0원입니다.'},
 mortgage_interest:{kind:'doubt',field:'monthlyMortgagePayment',label:'매달 갚는 돈',text:()=>'매달 갚는 돈이 이자보다 적어 대출이 줄지 않습니다.'},
 jeonse_no_deposit:{kind:'doubt',field:'deposit',label:'보증금',text:()=>'전세인데 보증금이 0원입니다.'},
 early_pension:{kind:'doubt',field:'selfPensionStartAge',label:'국민연금 시작 나이',text:i=>`국민연금은 ${autoPensionStartAge(i.currentAge)-5}세보다 일찍 받을 수 없습니다.`},
 mortgage_ratio:{kind:'note',field:'mortgageBalance',label:'대출 잔액',text:()=>'대출 잔액이 집값의 90%를 넘습니다.'},
 no_asset:{kind:'note',field:'savingsBalance',label:'예금·현금',text:()=>'가진 돈과 소득이 모두 0원입니다.'},
 real_return:{kind:'note',field:'investmentReturnRate',label:'투자 수익률',text:i=>`투자 수익률(${i.investmentReturnRate}%)이 물가 상승률(${i.inflationRate}%)보다 높지 않아 투자한 돈의 가치가 줄어듭니다.`},
 pension_start:null,   // retiring after the pension starts is a normal plan
};
const ORDER=['stop','doubt','note'];

export function inputProblems(input) {
 return validateInput(input).flatMap(({key})=>{
  const p=PROBLEMS[key];
  return p?[{key,kind:p.kind,field:p.field,label:p.label,text:p.text(input)}]:[];
 }).sort((a,b)=>ORDER.indexOf(a.kind)-ORDER.indexOf(b.kind));
}
// 잘못 넣은 채 둔 칸(칸마다 { label, used }). 결과는 맞지만 화면에 보이는 값으로 계산한 것이 아니다
export const leftWrong=fields=>Object.entries(fields).map(([field,{label,used}])=>({key:`left:${field}`,kind:'left',field,label,text:`‘${label}’ 칸의 값이 잘못됐습니다. 아래 결과는 ${used}일 때입니다.`}));
const has=kind=>input=>inputProblems(input).some(p=>p.kind===kind);
export const cannotCalculate=has('stop'),looksTooGood=has('doubt');
