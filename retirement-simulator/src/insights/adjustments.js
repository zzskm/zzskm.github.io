import { isAlreadyRetired } from '../model/effectiveInput.js';
import { livingLevelName } from './livingStandard.js';

const kindOf=group=>group==='housing'||group==='homePension'?'home':group==='least'?'spending':group;
const ageText=age=>age===null?'부족 없음':`${age}세부터 부족`;
const changes=(input,patch)=>patch&&Object.keys(patch).some(k=>patch[k]!==input[k]);

// Up to three things to try, most effective first and never two of the same kind.
// The pair of the two best changes joins only when no single change is enough.
// A plan with little to improve is filled up with two bad cases worth checking.
// The step up to the least living cost always gets a place: first when there is room to spare, otherwise last, because it costs success.
export function pickAdjustments(input, insights, targets, limit=3) {
 const least=insights.items.find(item=>item.group==='least');
 if(least){
  const others=pickAdjustments(input,{...insights,items:insights.items.filter(item=>kindOf(item.group)!=='spending')},null,limit-1);
  return [...(insights.mode==='relax'?[least,...others]:[...others,least]),...badCases(input,targets)].slice(0,limit);
 }
 const picked=[],kinds=new Set();
 const singles=[];
 for(const item of insights.items){
  if(item.group==='combined'||kinds.has(kindOf(item.group)))continue;
  kinds.add(kindOf(item.group));singles.push(item);
 }
 const combined=insights.items.find(item=>item.group==='combined');
 const enough=singles.some(item=>item.depletionTo===null&&item.newRate>=75);
 const useCombined=combined&&(!enough||singles.length<limit);
 picked.push(...insights.items.filter(item=>singles.slice(0,useCombined?limit-1:limit).includes(item)||(useCombined&&item===combined)));
 return [...picked,...badCases(input,targets)].slice(0,limit);
}
function badCases(input, targets) {
 if(!targets)return [];
 const retired=isAlreadyRetired(input);
 return [
  {key:'shock',group:'check',label:retired?'지금부터 시장이 나빠지면':'퇴직 직후 시장이 나빠지면',why:'5년 동안 수익률이 10%p 낮고 그 밖에는 일정한 경우입니다.',patch:targets.shock.patch,checked:targets.shock.depletionAge},
  {key:'longevity',group:'check',label:`${targets.longevity.endAge}세까지 살면`,why:'수익률은 일정하고 계획보다 5년 더 사는 경우입니다.',patch:targets.longevity.patch,checked:targets.longevity.depletionAge},
 ].filter(item=>changes(input,item.patch));
}

// What the change does to the result, in the same words as the conclusion.
export function adjustmentOutcome(item, mode) {
 if(item.group==='check')return [{label:'결과',to:ageText(item.checked)}];
 const rows=[];
 if(item.group==='least')rows.push({label:'노후 생활 수준',to:livingLevelName(item.levelTo)});
 if(mode!=='improve-weak'||item.group==='least')rows.push({label:'성공확률',from:`${item.baseRate}%`,to:`${item.newRate}%`});
 if(item.depletionFrom!==item.depletionTo)rows.push({label:'처음 부족',from:item.depletionFrom===null?'없음':`${item.depletionFrom}세`,to:item.depletionTo===null?'없음':`${item.depletionTo}세`});
 else if(item.shortYearsFrom!==item.shortYearsTo)rows.push({label:'부족한 해',from:`${item.shortYearsFrom}년`,to:`${item.shortYearsTo}년`});
 else if(item.shortfallDelta>0&&mode==='improve-weak')rows.push({label:'마지막 부족액',to:`약 ${Math.round(item.shortfallDelta).toLocaleString()}만원 감소`});
 return rows;
}
