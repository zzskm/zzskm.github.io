import { ASSUMPTIONS } from '../../model/assumptions.js';
import { hasSideWork, sideWorkEndAge } from '../../model/effectiveInput.js';

// Income and spending groups shown to people. Moving surplus into investments is not spending, so it is left out.
export const INCOME=[['work','근로'],['pension','연금'],['other','기타 수입']];
export const EXPENSE=[['living','생활'],['housing','주거·대출'],['medical','의료·건보'],['children','자녀']];
const total=(flow,groups)=>groups.reduce((sum,[key])=>sum+flow[key],0);
const withTotals=flow=>{const income=total(flow,INCOME),expense=total(flow,EXPENSE);return {...flow,income,expense,net:income-expense};};

export function groupMonthlyFlow(y) {
 return withTotals({
  age:y.age,
  work:y.selfSalaryMonthly+y.spouseSalaryMonthly,
  pension:y.selfPensionMonthly+y.spousePensionMonthly+(y.basicPensionMonthly??0)+(y.homePensionMonthly??0),
  other:y.bridgeSideMonthly,
  living:y.livingMonthly,
  housing:y.mortgageMonthly+(y.maintMonthlyOut??0)+(y.rentMonthlyOut??0),
  medical:y.medicalMonthly+y.healthInsMonthly,   // 간병비 포함
  children:y.childMonthly,
 });
}

// Things that happen in the plan, by the planner's age. Those with a flag are named on the asset chart; minor ones only when there is room.
export function planEvents(input, result) {
 const years=result.yearlyAssetFlow,first=years[0].age,end=result.simEndAge,events=[];
 const add=(age,label,flag)=>{if(age>=first&&age<=end)events.push({age,label,...flag});};
 if(input.retireAge>input.currentAge)add(input.retireAge,'퇴직',{flag:'퇴직'});
 if(result.selfNpMonthly>0&&input.selfPensionStartAge>input.currentAge)add(input.selfPensionStartAge,'국민연금 시작',{flag:'국민연금'});
 if(hasSideWork(input)&&sideWorkEndAge(input)<=input.selfLifeExpectancy)add(sideWorkEndAge(input),'퇴직 후 일 그만두기',{flag:'일 그만두기',minor:true});
 if(input.spouseEnabled){
  const at=age=>input.currentAge+age-input.spouseCurrentAge,lives=age=>age>input.spouseCurrentAge&&age<=input.spouseLifeExpectancy;
  if(input.spouseCurrentSalary>0&&lives(input.spouseRetireAge))add(at(input.spouseRetireAge),'배우자 퇴직');
  if(result.spouseNpMonthly>0&&lives(input.spousePensionStartAge))add(at(input.spousePensionStartAge),'배우자 국민연금 시작');
 }
 for(const e of result.childEventList)add(e.age,e.label,{flag:e.label,minor:true});
 for(const e of result.downsizeEvents)add(e.age,e.label!=='주택 다운사이징'?e.label:!(e.repaid>0)?'집 줄이기':e.loanLeft>0?'집 줄이고 대출 일부 갚음':'집 줄이고 대출 다 갚음',{flag:e.toRent?'월세로':e.label==='주택 다운사이징'?'집 줄이기':'주택연금'});
 years.forEach((y,n)=>{
  const before=years[n-1];
  if(!before)return;
  if(before.mortgage>0&&y.mortgage===0&&!result.downsizeEvents.some(e=>e.age===y.age&&(e.label!=='주택 다운사이징'||e.repaid>0&&e.loanLeft===0)))add(y.age,'대출 다 갚음');
 });
 // 간병비는 한 사람마다 마지막 몇 해에 든다. 이미 들고 있으면 '시작'이 아니다
 if(input.careEnabled&&input.careMonthlyCost>0&&input.careYears>0){
  const start=life=>life-input.careYears+1,self=start(input.selfLifeExpectancy),spouse=start(input.spouseLifeExpectancy);
  const starts=[];
  if(self>input.currentAge)starts.push([self,input.spouseEnabled?'본인 간병 시작':'간병 시작']);
  if(input.spouseEnabled&&spouse>input.spouseCurrentAge)starts.push([input.currentAge+spouse-input.spouseCurrentAge,'배우자 간병 시작']);
  starts.sort((a,b)=>a[0]-b[0]).forEach(([age,label],n)=>add(age,label,n===0&&{flag:'간병'}));
 }
 if(end>input.selfLifeExpectancy)add(end,`계획의 끝(배우자 ${input.spouseLifeExpectancy}세)`);
 return events.sort((a,b)=>a.age-b.age);
}

// Average month in each stretch of the plan. A new stretch starts where the plan itself changes:
// retirement, the end of work after it, own pension, the age spending is cut, and the care years that run to the end.
export function ageBands(input, result) {
 const years=result.yearlyAssetFlow,first=years[0].age,end=years.at(-1).age,lateAge=ASSUMPTIONS.lifeCycle.lateLifeAge;
 let care=null;
 for(let n=years.length-1;n>=0&&years[n].careMonthly>0;n--)care=years[n].age;
 const cut=(input.lateLifeSpendingCut??0)>0&&Math.max(lateAge,input.retireAge);
 const workEnd=hasSideWork(input)?sideWorkEndAge(input):null;
 const starts=[...new Set([first,input.retireAge,workEnd,input.selfPensionStartAge,cut||null,care].filter(age=>age!==null&&age>=first&&age<=end))].sort((a,b)=>a-b);
 const events=planEvents(input,result);
 return starts.map((from,n)=>{
  const to=n+1<starts.length?starts[n+1]-1:end,rows=years.filter(y=>y.age>=from&&y.age<=to).map(groupMonthlyFlow);
  const flow=Object.fromEntries([...INCOME,...EXPENSE].map(([key])=>[key,Math.round(rows.reduce((sum,r)=>sum+r[key],0)/rows.length)]));
  const working=from<input.retireAge,pension=from>=input.selfPensionStartAge;
  const label=care!==null&&from>=care?'간병비가 드는 때':cut&&from>=cut?'생활비를 줄인 뒤'
   :working?(pension?'일하면서 연금':'일하는 동안'):workEnd!==null&&from<workEnd?(pension?'일하면서 연금':'퇴직 후 일하는 동안'):pension?'연금 받는 동안':'연금 받기 전';
  return {from,to,label,...withTotals(flow),events:events.filter(e=>e.age>=from&&e.age<=to)};
 });
}
