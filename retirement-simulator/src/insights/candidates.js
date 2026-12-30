import { normalizeInput } from '../state/migration.js';
import { hasSideWork, homePlan, homePlanPatch, isAlreadyRetired, retirementStartAge, sideWorkEndAge } from '../model/effectiveInput.js';
import { calculateScenario } from '../model/cashflow.js';
const LATEST_RETIREMENT=70;
const canWorkLonger=input=>!isAlreadyRetired(input)&&input.selfCurrentSalary>0;
// When putting retirement off by `tried` years still leaves a shortage: the earliest later age that leaves none, or null.
function lastingRetireAge(input, tried) {
 const lasts=age=>calculateScenario(normalizeInput({...input,retireAge:age}),undefined,undefined,{lite:true}).depletionAge===null;
 const last=Math.min(LATEST_RETIREMENT,input.selfLifeExpectancy-1);
 if(input.retireAge+tried>=last||lasts(input.retireAge+tried))return null;
 for(let age=input.retireAge+tried+1;age<=last;age++)if(lasts(age))return age;
 return null;
}
// why: one short line with what the label does not say, mostly the values before and after.
export function buildCandidates(input, mode='improve') {
 const out=[],retireStart=retirementStartAge(input),bridge=retireStart<input.selfPensionStartAge;   // bridge: some years without work and pension
 const add=(key,label,why,patch,burden,group)=>{
  const applied=normalizeInput({...input,...patch});
  const exact=Object.fromEntries(Object.keys(patch).filter(k=>applied[k]!==input[k]).map(k=>[k,applied[k]]));
  if(Object.keys(exact).length)out.push({key,label,why,patch:exact,burden,group});
 };
 if(mode==='relax'){
  for(const n of [1,2,3])if(input.retireAge-n>input.currentAge)add(`earlier${n}`,`퇴직 ${n}년 앞당기기`,`${input.retireAge}세에서 ${input.retireAge-n}세로 앞당깁니다.`,{retireAge:input.retireAge-n},n,'retirement');
  for(const p of [.05,.1,.15]){
   const n=Math.max(1,Math.round(input.retirementLivingCost*p));
   if(input.retirementLivingCost+n<=3000)add(`spend${n}`,`노후 월 생활비 ${n}만원 늘리기`,`${bridge?'연금 받는 동안 ':''}월 ${input.retirementLivingCost.toLocaleString()}만원에서 ${(input.retirementLivingCost+n).toLocaleString()}만원으로 늘립니다.`,{retirementLivingCost:input.retirementLivingCost+n},1,'spending');
  }
  return out;
 }
 if(canWorkLonger(input))for(const n of [1,2,3,5])if(input.retireAge+n<=Math.min(75,input.selfLifeExpectancy-1))add(`later${n}`,`퇴직 ${n}년 늦추기`,`${input.retireAge}세에서 ${input.retireAge+n}세로 늦춥니다.`,{retireAge:input.retireAge+n},n,'retirement');
 const enough=canWorkLonger(input)&&lastingRetireAge(input,5);
 if(enough)add(`later${enough-input.retireAge}`,`퇴직 ${enough-input.retireAge}년 늦추기`,`${input.retireAge}세에서 ${enough}세로 늦춥니다. 수익률이 일정하면 부족이 없어지는 가장 이른 나이입니다.`,{retireAge:enough},enough-input.retireAge,'retirement');
 for(const p of [.05,.1,.15,.2]){
  const b=Math.max(50,Math.round(input.bridgeLivingCost*(1-p))),r=Math.max(50,Math.round(input.retirementLivingCost*(1-p)));
  if(b<=input.bridgeLivingCost&&r<=input.retirementLivingCost)add(`cut${p}`,`퇴직 후 생활비 약 ${Math.round(p*100)}% 줄이기`,!bridge||b===r?`월 ${r.toLocaleString()}만원으로 줄입니다.`:`연금 받기 전 월 ${b.toLocaleString()}만원, 받는 동안 ${r.toLocaleString()}만원으로 줄입니다.`,{bridgeLivingCost:b,retirementLivingCost:r},Math.ceil(p*20),'spending');
 }
 if(retireStart<sideWorkEndAge(input))for(const n of [25,50,100])if(input.postRetireSideIncome+n<=2000)add(`side${n}`,`퇴직 후 ${sideWorkEndAge(input)}세까지 월 ${n}만원 ${hasSideWork(input)?'더 ':''}벌기`,'세금을 뺀 금액입니다.',{postRetireSideIncome:input.postRetireSideIncome+n},Math.ceil(n/25),'bridge');
 if(!isAlreadyRetired(input)&&input.selfCurrentSalary>0)for(const p of [.05,.1,.15]){
  const n=Math.min(input.workingLivingCost-50,Math.max(1,Math.round(input.workingLivingCost*p)));
  if(n>0)add(`save${n}`,`지금부터 월 ${n}만원 덜 쓰고 저축`,`지금 생활비를 월 ${input.workingLivingCost.toLocaleString()}만원에서 ${(input.workingLivingCost-n).toLocaleString()}만원으로 줄입니다.`,{workingLivingCost:input.workingLivingCost-n},Math.ceil(p*20),'saving');
 }
 if(input.spouseEnabled&&input.spouseCurrentSalary>0&&input.spouseRetireAge>input.spouseCurrentAge)for(const n of [1,2,3])if(input.spouseRetireAge+n<=Math.min(75,input.spouseLifeExpectancy-1))add(`spouse${n}`,`배우자 퇴직 ${n}년 늦추기`,`배우자 나이로 ${input.spouseRetireAge}세에서 ${input.spouseRetireAge+n}세로 늦춥니다.`,{spouseRetireAge:input.spouseRetireAge+n},n,'spouse');
 if(input.housingMode==='own'&&input.housePrice>0)for(const ratio of [.8,.6,.4]){
  if(homePlan(input)==='pension')break;   // 이미 고른 집 활용 방법은 바꾸지 않는다
  if(input.downsizeEnabled&&ratio>=input.downsizeRatio)continue;
  const age=retireStart;
  if(age<input.selfLifeExpectancy)add(`house${ratio}`,`${age}세에 집값 ${Math.round(ratio*100)}%짜리 집으로 옮기기`,`이사 비용${input.hasMortgage?'과 대출':''}을 내고 남은 돈은 예금에 넣습니다. 그래도 바닥나면 월세로 옮깁니다.`,{downsizeEnabled:true,downsizeAge:age,downsizeRatio:ratio},Math.ceil((1-ratio)*5),'housing');
 }
 if(input.housingMode==='own'&&input.housePrice>0&&homePlan(input)==='none')for(const start of [65,70,75]){
  const age=Math.max(start,retireStart);
  if(age>=input.selfLifeExpectancy||(start>65&&age===Math.max(start-5,retireStart)))continue;
  const patch={...homePlanPatch('pension'),homePensionAge:age};
  if(!calculateScenario(normalizeInput({...input,...patch})).homePension?.eligible)continue;
  // 집을 팔지 않고 매달 받는다. 집 축소와 같은 묶음이라 둘을 함께 제안하지 않는다
  add(`pension${age}`,`${age}세부터 주택연금 받기`,'살던 집에 살면서 매달 받습니다. 남는 집값은 줄어듭니다.',patch,2,'homePension');
 }
 return out;
}
