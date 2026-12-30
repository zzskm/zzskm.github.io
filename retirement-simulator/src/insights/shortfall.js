const range=p=>p.startAge===p.endAge?`${p.startAge}세`:`${p.startAge}~${p.endAge}세`;

// none: never short / temporary: every gap recovers / lasting: short until the plan ends / repeated: both.
export function shortfallKind(result) {
 const periods=result.shortfallPeriods??[];
 if(!periods.length)return 'none';
 if(periods.at(-1).recovers)return 'temporary';
 return periods.length>1?'repeated':'lasting';
}
export function shortfallRanges(result) { return (result.shortfallPeriods??[]).map(range).join(', '); }
// The first gap, for its dot in the chart. The other gaps are red there, and the headline names them all.
export function firstShortText(result) { const p=result.shortfallPeriods[0]; return p.recovers?`${range(p)} 부족`:`${p.startAge}세부터 부족`; }
export function maxShortfall(result) { return Math.max(0,...(result.shortfallPeriods??[]).map(p=>p.maxShortfall)); }
export function shortYears(result) { return (result.shortfallPeriods??[]).reduce((sum,p)=>sum+p.endAge-p.startAge+1,0); }
