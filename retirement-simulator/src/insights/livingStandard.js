import { ASSUMPTIONS } from '../model/assumptions.js';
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
  if(!worst||monthly/least<worst.monthly/worst.least)worst={age:y.age,people,monthly,least:Math.round(least),comfortable:Math.round(comfortable)};
 }
 return worst&&{...worst,level:worst.monthly<worst.least?'below':worst.monthly<worst.comfortable?'between':'comfortable'};
}

const LEVEL={below:'최소보다 낮음',between:'최소와 적정 사이',comfortable:'적정 이상'};
export function livingStandardText(s) {
 const who=s.people==='couple'?'부부':'1인',n=v=>v.toLocaleString();
 return {title:LEVEL[s.level],sentence:s.level==='below'
  ?`가장 빠듯한 ${s.age}세에 월 ${n(s.monthly)}만원을 씁니다. ${who} 최소 ${n(s.least)}만원보다 ${n(s.least-s.monthly)}만원 적습니다.`
  :`${s.age}세 월 ${n(s.monthly)}만원 · ${who} 최소 ${n(s.least)}만, 적정 ${n(s.comfortable)}만`};
}
