import { fmt만원 } from '../utils/formatting.js';
const range=p=>p.startAge===p.endAge?`${p.startAge}세`:`${p.startAge}~${p.endAge}세`;

// none: never short / temporary: every gap recovers / lasting: short until the plan ends / repeated: both.
export function shortfallKind(result) {
 const periods=result.shortfallPeriods??[];
 if(!periods.length)return 'none';
 if(periods.at(-1).recovers)return 'temporary';
 return periods.length>1?'repeated':'lasting';
}
export function shortfallRanges(result) { return (result.shortfallPeriods??[]).map(range).join(', '); }
export function maxShortfall(result) { return Math.max(0,...(result.shortfallPeriods??[]).map(p=>p.maxShortfall)); }
export function shortYears(result) { return (result.shortfallPeriods??[]).reduce((sum,p)=>sum+p.endAge-p.startAge+1,0); }
export function shortfallSentences(result) {
 return (result.shortfallPeriods??[]).map(p=>{
  const amount=`자금이 부족합니다(최대 ${fmt만원(p.maxShortfall)}).`;
  if(p.recovers)return `${range(p)}에 ${amount} 이후에는 회복합니다.`;
  return p.startAge===p.endAge?`계획 마지막 해인 ${p.endAge}세에 ${amount}`:`${p.startAge}세부터 계획이 끝나는 ${p.endAge}세까지 ${amount}`;
 });
}
