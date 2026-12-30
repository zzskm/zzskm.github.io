import { normalizeInput } from '../state/migration.js';
import { hasSideWork, homePlan, homePlanPatch, isAlreadyRetired, retirementStartAge, sideWorkEndAge } from '../model/effectiveInput.js';
import { calculateScenario } from '../model/cashflow.js';
export function buildCandidates(input, mode='improve') {
 const out=[],retireStart=retirementStartAge(input);
 const add=(key,label,why,patch,burden,group)=>{
  const applied=normalizeInput({...input,...patch});
  const exact=Object.fromEntries(Object.keys(patch).filter(k=>applied[k]!==input[k]).map(k=>[k,applied[k]]));
  if(Object.keys(exact).length)out.push({key,label,why,patch:exact,burden,group});
 };
 if(mode==='relax'){
  for(const n of [1,2,3])if(input.retireAge-n>input.currentAge)add(`earlier${n}`,`퇴직 ${n}년 앞당기기`,'더 일찍 그만둬도 되는지 확인합니다.',{retireAge:input.retireAge-n},n,'retirement');
  for(const p of [.05,.1,.15]){
   const n=Math.max(1,Math.round(input.retirementLivingCost*p));
   if(input.retirementLivingCost+n<=3000)add(`spend${n}`,`노후 월 생활비 ${n}만원 늘리기`,'더 여유 있게 써도 되는지 확인합니다.',{retirementLivingCost:input.retirementLivingCost+n},1,'spending');
  }
  return out;
 }
 if(!isAlreadyRetired(input)&&input.selfCurrentSalary>0)for(const n of [1,2,3,5])if(input.retireAge+n<=Math.min(75,input.selfLifeExpectancy-1))add(`later${n}`,`퇴직 ${n}년 늦추기`,'더 오래 벌고 모아 둔 돈을 늦게 꺼냅니다.',{retireAge:input.retireAge+n},n,'retirement');
 for(const p of [.05,.1,.15,.2]){
  const b=Math.max(50,Math.round(input.bridgeLivingCost*(1-p))),r=Math.max(50,Math.round(input.retirementLivingCost*(1-p)));
  if(b<=input.bridgeLivingCost&&r<=input.retirementLivingCost)add(`cut${p}`,`퇴직 후 생활비 약 ${Math.round(p*100)}% 줄이기`,'연금 받기 전과 받는 동안의 생활비를 함께 줄입니다.',{bridgeLivingCost:b,retirementLivingCost:r},Math.ceil(p*20),'spending');
 }
 if(retireStart<sideWorkEndAge(input))for(const n of [25,50,100])if(input.postRetireSideIncome+n<=2000)add(`side${n}`,`퇴직 후 ${sideWorkEndAge(input)}세까지 월 ${n}만원 ${hasSideWork(input)?'더 ':''}벌기`,'퇴직한 뒤 다시 일해서 버는 세후 금액입니다.',{postRetireSideIncome:input.postRetireSideIncome+n},Math.ceil(n/25),'bridge');
 if(!isAlreadyRetired(input)&&input.selfCurrentSalary>0)for(const p of [.05,.1,.15]){
  const n=Math.min(input.workingLivingCost-50,Math.max(1,Math.round(input.workingLivingCost*p)));
  if(n>0)add(`save${n}`,`지금부터 월 ${n}만원 덜 쓰고 저축`,'퇴직할 때까지 줄인 만큼 예금이 늘어납니다.',{workingLivingCost:input.workingLivingCost-n},Math.ceil(p*20),'saving');
 }
 if(input.spouseEnabled&&input.spouseCurrentSalary>0&&input.spouseRetireAge>input.spouseCurrentAge)for(const n of [1,2,3])if(input.spouseRetireAge+n<=Math.min(75,input.spouseLifeExpectancy-1))add(`spouse${n}`,`배우자 퇴직 ${n}년 늦추기`,'가구가 버는 기간을 늘립니다.',{spouseRetireAge:input.spouseRetireAge+n},n,'spouse');
 if(input.housingMode==='own'&&input.housePrice>0)for(const ratio of [.8,.6,.4]){
  if(homePlan(input)==='pension')break;   // 이미 고른 집 활용 방법은 바꾸지 않는다
  if(input.downsizeEnabled&&ratio>=input.downsizeRatio)continue;
  const age=retireStart;
  if(age<input.selfLifeExpectancy)add(`house${ratio}`,`${age}세에 집값 ${Math.round(ratio*100)}%짜리 집으로 옮기기`,`${input.hasMortgage?'집값 차액에서 이사 비용을 빼고, 남은 대출을 갚은 뒤 예금에 넣습니다.':'집값 차액에서 이사 비용을 빼고 예금에 넣습니다.'} 그래도 돈이 바닥나면 월세로 옮깁니다.`,{downsizeEnabled:true,downsizeAge:age,downsizeRatio:ratio},Math.ceil((1-ratio)*5),'housing');
 }
 if(input.housingMode==='own'&&input.housePrice>0&&homePlan(input)==='none')for(const start of [65,70,75]){
  const age=Math.max(start,retireStart);
  if(age>=input.selfLifeExpectancy||(start>65&&age===Math.max(start-5,retireStart)))continue;
  const patch={...homePlanPatch('pension'),homePensionAge:age};
  if(!calculateScenario(normalizeInput({...input,...patch})).homePension?.eligible)continue;
  // 집을 팔지 않고 매달 받는다. 집 축소와 같은 묶음이라 둘을 함께 제안하지 않는다
  add(`pension${age}`,`${age}세부터 주택연금 받기`,'살던 집에 계속 살면서 집을 담보로 매달 받습니다. 남기는 집값은 줄어듭니다.',patch,2,'homePension');
 }
 return out;
}
