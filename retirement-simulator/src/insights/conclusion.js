import { calculateScenario } from '../model/cashflow.js';
import { homePlan, isAlreadyRetired, movesToRent } from '../model/effectiveInput.js';
import { fmt만원 } from '../utils/formatting.js';
import { livingStandard, livingStandardText } from './livingStandard.js';
import { shortfallKind, shortfallRanges, shortfallSentences, shortYears } from './shortfall.js';

// How much is missing per month in retirement: the smallest cut in the monthly living cost after
// retirement (both before and after the pension starts) that leaves no short year, in whole 만원.
// It uses the same fixed-return projection as the headline, so entering the cut gives the promised result.
// 0: nothing is missing. null: no cut can fix it, because money runs out before retirement or other costs are too large.
export function monthlyGap(input, result) {
 if(result.depletionAge===null)return 0;
 if(shortBeforeRetirement(input,result))return null;
 const {bridgeLivingCost:bridge,retirementLivingCost:late}=input;
 const holds=n=>calculateScenario({...input,bridgeLivingCost:Math.max(0,bridge-n),retirementLivingCost:Math.max(0,late-n)},undefined,undefined,{lite:true}).depletionAge===null;
 let lo=0,hi=Math.ceil(Math.max(bridge,late));
 if(!holds(hi))return null;
 while(hi-lo>1){const mid=Math.floor((lo+hi)/2);if(holds(mid))hi=mid;else lo=mid;}
 return hi;
}
export function shortBeforeRetirement(input, result) {
 return !isAlreadyRetired(input)&&result.depletionAge!==null&&result.depletionAge<input.retireAge;
}

// The words are about the rate alone. They must not sound like a promise, nor say anything about how well one lives.
export function mcVerdict(rate) {
 if(rate>=90)return {text:'높은 편',tone:'emerald'};
 if(rate>=75)return {text:'경계',tone:'amber'};
 return {text:'위험',tone:'red'};
}

// One short status for tabs, comparison cards and the bar under the inputs.
export function statusText(result) {
 const kind=shortfallKind(result);
 if(kind==='none')return '부족 없음';
 return kind==='lasting'?`${result.depletionAge}세부터 부족`:`${shortfallRanges(result)} 부족`;
}

// What is wrong besides the success rate, for the one line under the inputs. Nothing wrong says nothing.
export function concerns(input, result) {
 if(result.depletionAge!==null)return [statusText(result)];
 const living=livingStandard(input,result);
 return living?.level==='below'?[livingStandardText(living).short]:[];
}

const RANK=['emerald','amber','red'];
const worse=(...tones)=>tones.filter(Boolean).sort((a,b)=>RANK.indexOf(b)-RANK.indexOf(a))[0]??null;

// The single conclusion. Headline and colour are decided together here, so the words are never calmer than the box.
// Without a success rate (not known yet, or it could not be calculated) nothing may look fine: the headline names
// the fixed-return condition and the tone stays null.
export function buildConclusion(input, result, successRate=null, gap=monthlyGap(input,result)) {
 const kind=shortfallKind(result),retired=isAlreadyRetired(input),shock=input.projectionStress===true&&input.stressTest!=='none';
 const chance=successRate===null?null:mcVerdict(successRate).tone;
 const early=shortBeforeRetirement(input,result);
 const move=result.downsizeEvents.find(e=>e.toRent);
 const moved=move?[`${move.age}세에 돈이 바닥나 ${move.label==='집 팔고 월세로 이사'?'집을 팔고':'전세를 빼고'} 월세로 옮긴 결과입니다.`]:[];
 if(kind==='none'){
  const left=result.yearlyAssetFlow.at(-1)?.financialAssets??0;
  const poor=livingStandard(input,result)?.level==='below',end=`${result.simEndAge}세`;
  const when=shock?(chance==='red'?'시장 충격이 오면 ':'시장 충격이 와도 '):chance===null?'수익률이 일정하면 ':'';
  const words=chance==='red'?`${end} 전에 돈이 모자랄 위험이 큽니다`
   :chance==='amber'?`${end}까지 버틸 수 있지만 여유가 적습니다`
   :poor?`${end}까지 버티지만 생활비가 최소 생활비보다 적습니다`
   :chance===null?`${end}까지 버팁니다`:`${end}까지 버틸 가능성이 높습니다`;
  return {kind,gap:0,tone:worse(chance,poor?'amber':null),headline:when+words,
   details:[`${chance===null?'':'수익률이 일정하면 '}${end}에 금융자산 ${fmt만원(left)}이 남습니다(오늘 돈 기준).`,...moved]};
 }
 const until=kind!=='lasting'?`${shortfallRanges(result)}에 돈이 모자랍니다`
  :result.depletionAge<=input.currentAge?'올해부터 돈이 모자랍니다':`${result.depletionAge}세부터 돈이 모자랍니다`;
 const missing=early?'퇴직 전부터 부족':gap===null?null:`${retired?'지금부터':'노후에'} 매달 약 ${gap.toLocaleString()}만원 부족`;
 const details=[...shortfallSentences(result),...moved];
 if(early)details.push('퇴직한 뒤의 생활비를 줄여도 해결되지 않습니다. 지금의 지출과 저축을 먼저 조정해 주세요.');
 else if(gap===null)details.push('생활비를 줄이는 것만으로는 해결되지 않습니다. 주거비·대출·의료비까지 함께 살펴봐야 합니다.');
 else {
  const cut={...input,bridgeLivingCost:Math.max(0,input.bridgeLivingCost-gap),retirementLivingCost:Math.max(0,input.retirementLivingCost-gap)};
  const poor=livingStandard(cut,calculateScenario(cut))?.level==='below';
  details.push(`${retired?'지금부터':'퇴직 후'} 생활비를 매달 ${gap.toLocaleString()}만원 줄이면 수익률이 일정할 때 부족이 없어집니다.${poor?' 다만 그러면 최소 생활비보다 적게 쓰게 됩니다.':''}`);
 }
 return {kind,gap,tone:worse(chance,shortYears(result)>5?'red':'amber'),headline:[(shock?'시장 충격이 오면 ':'')+until,missing].filter(Boolean).join(' · '),details};
}

// What the success rate leaves out, shown right next to it.
export function chanceScope(input) {
 const unusedHome=input.housingMode==='own'&&input.housePrice>0&&homePlan(input)==='none'&&!movesToRent(input);
 return `투자 수익률만 흔든 값입니다. 수명, 물가, 소득, 간병은 넣은 값대로 고정했습니다.${unusedHome?' 집은 쓰지 않은 결과입니다.':movesToRent(input)?' 돈이 바닥나면 집을 팔고 월세로 옮긴다고 봤습니다.':''}`;
}

// Why a plan with no shortage can still have a success rate below 100%.
export function chanceSentence(result, mc) {
 const rate=mc.successRate,start='수익률이 해마다 오르내린다고 보면';
 if(rate>=100)return `${start} 거의 모든 경우에 끝까지 버텼습니다. 그래도 실제 미래를 보장하지는 않습니다.`;
 if(rate<=0)return `${start} 끝까지 버틴 경우가 거의 없습니다.`;
 const often=mc.medianDepletionAge==null?'':` 모자란 경우는 보통 ${mc.medianDepletionAge}세부터였습니다.`;
 return result.depletionAge===null
  ?`${start} 100번 중 ${rate}번꼴로 끝까지 버텼습니다. 보장이 아닙니다.${often}`
  :`${start} 100번 중 ${rate}번꼴로 끝까지 버텼습니다.${often}`;
}
