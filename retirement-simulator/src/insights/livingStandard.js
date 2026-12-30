import { ASSUMPTIONS } from '../model/assumptions.js';
import { calculateScenario } from '../model/cashflow.js';
import { retirementStartAge } from '../model/effectiveInput.js';

// Lasting to the end says nothing about how well one lives. This compares what the plan spends after retirement with
// what people over 50 call the least and the comfortable cost of old age, in the year where the margin is smallest.
// Rent, deposits, loans, children and care are left out: paying more for them is not living better.
export function livingStandard(input, result) {
 const start=retirementStartAge(input);
 let worst=null;
 for(const y of result.yearlyAssetFlow){
  if(y.age<start)continue;
  const people=y.selfAlive&&y.spouseAlive?'couple':'single',{least,comfortable}=ASSUMPTIONS.lifeCycle.livingStandard[people];
  const monthly=y.livingMonthly+y.maintMonthlyOut+y.medicalMonthly-y.careMonthly+y.healthInsMonthly;
  if(!worst||monthly/least<worst.monthly/worst.least)worst={age:y.age,people,monthly,least:Math.round(least),comfortable:Math.round(comfortable),
   parts:[['생활비',y.livingMonthly],['관리비',y.maintMonthlyOut],['의료비',y.medicalMonthly-y.careMonthly],['건강보험료',y.healthInsMonthly]].filter(([,amount])=>amount>0)};
 }
 return worst&&{...worst,level:worst.monthly<worst.least?'below':worst.monthly<worst.comfortable?'between':'comfortable'};
}

// The smallest monthly living cost after retirement that reaches the least people need even in the tightest year,
// for whichever stage spends less now. null: the plan is not below it, or no amount the input accepts is enough.
export function leastLivingCost(input) {
 const at=n=>({bridgeLivingCost:Math.max(input.bridgeLivingCost,n),retirementLivingCost:Math.max(input.retirementLivingCost,n)});
 const reaches=n=>{const plan={...input,...at(n)};return livingStandard(plan,calculateScenario(plan))?.level!=='below';};
 let lo=0,hi=3000;
 if(reaches(lo)||!reaches(hi))return null;
 while(hi-lo>1){const mid=Math.floor((lo+hi)/2);if(reaches(mid))hi=mid;else lo=mid;}
 return {amount:hi,patch:Object.fromEntries(Object.entries(at(hi)).filter(([k,v])=>v!==input[k]))};
}

// One name for each level, wherever it is shown. `short` stands alone, without the heading '노후 생활 수준'.
const LEVEL={below:'최소 생활비보다 적음',between:'최소와 적정 사이',comfortable:'적정 이상'};
export const livingLevelName=level=>LEVEL[level];
export function livingStandardText(s) {
 const who=s.people==='couple'?'부부':'1인',n=v=>v.toLocaleString(),living=s.parts.find(([name])=>name==='생활비')?.[1]??0,others=s.parts.filter(([name])=>name!=='생활비').map(([name])=>name);
 // The amount is not the living cost that was entered, so it says what else is in it.
 const sum=living>0&&others.length?`(생활비 ${n(living)}만 + ${others.join('·')} ${n(s.monthly-living)}만)`:'';
 return {title:LEVEL[s.level],short:s.level==='below'?LEVEL.below:`생활비 ${LEVEL[s.level]}`,sentence:s.level==='below'
  ?`가장 빠듯한 ${s.age}세에 월 ${n(s.monthly)}만원을 씁니다${sum}. ${who} 최소 ${n(s.least)}만원보다 ${n(s.least-s.monthly)}만원 적습니다.`
  :`가장 빠듯한 ${s.age}세에 월 ${n(s.monthly)}만원을 씁니다(${who} 최소 ${n(s.least)}만, 적정 ${n(s.comfortable)}만).`};
}
