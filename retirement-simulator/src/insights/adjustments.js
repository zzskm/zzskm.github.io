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
  {key:'shock',group:'check',label:retired?'지금부터 시장이 나빠지면':'퇴직 직후 시장이 나빠지면',why:'5년 동안 수익률이 10%p 낮은 경우입니다.',patch:targets.shock.patch,checked:targets.shock.depletionAge},
  {key:'longevity',group:'check',label:`${targets.longevity.endAge}세까지 살면`,why:'계획보다 5년 더 사는 경우입니다.',patch:targets.longevity.patch,checked:targets.longevity.depletionAge},
 ].filter(item=>changes(input,item.patch));
}

const LEAD={
 relax:'여유가 있어 이런 선택도 할 수 있습니다.',
 improve:'효과가 큰 순서입니다.',
 'improve-weak':'한 가지만으로는 부족합니다. 여러 조정을 함께 적용해 보세요.',
};
// The line above the suggestions says what the cards below it are. It speaks of room to spare only when there is some: not to a
// plan that spends too little, where the first step can cost all of the success, nor when the input makes the result look better
// than it is (doubtful). The step up to the least living cost is no improvement of the rate, so it is announced on its own.
export function adjustmentLead(mode, items, doubtful=false) {
 const least=items.some(item=>item.group==='least'),helps=items.some(item=>!['least','check'].includes(item.group));
 if(mode==='relax')return doubtful?'입력을 고치면 조정안도 달라집니다.':least?'최소 생활비까지 늘려도 되는지 확인해 보세요.':helps?LEAD.relax:'나쁜 경우에도 버티는지 확인해 보세요.';
 return (helps?LEAD[mode]:'한두 가지를 바꿔서는 나아지지 않습니다.')+(least?' 최소 생활비까지 늘리는 경우도 넣었습니다.':'');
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
