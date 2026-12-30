import { ASSUMPTIONS } from '../model/assumptions.js';
import { calculateScenario } from '../model/cashflow.js';
import { runMonteCarlo } from '../model/monteCarlo.js';
import { normalizeInput } from '../state/migration.js';
import { retirementStartAge, sideWorkEndAge } from '../model/effectiveInput.js';
import { buildCandidates } from './candidates.js';
import { leastLivingCost, livingStandard } from './livingStandard.js';
import { shortYears } from './shortfall.js';
// Same number of runs as the main result, so a suggestion shows the rate its comparison plan will have.
export const INSIGHT_MC_RUNS=ASSUMPTIONS.monteCarlo.runs;
const HOME_GROUPS=['housing','homePension'];
const final=r=>r.yearlyAssetFlow.at(-1)?.financialAssets??0;
export function findInsights(input,baseSuccessRate) {
 const mode=baseSuccessRate>=90?'relax':'improve';
 const baseDet=calculateScenario(input);
 const poor=livingStandard(input,baseDet)?.level==='below';
 const detCandidates=buildCandidates(input,mode).map(c=>{
  const patched=normalizeInput({...input,...c.patch}),det=calculateScenario(patched);
  return {...c,det,score:(det.readinessRatio-baseDet.readinessRatio)*10000+Math.max(-1000000,Math.min(1000000,final(det)-final(baseDet)))-c.burden*100,patched};
 }).filter(c=>{
  // Lasting longer by living below the least people need is no improvement, a plan already there has no room to stop work sooner,
  // and spending a little more is no answer while it is still too little.
  if(mode==='relax'&&poor&&c.group==='retirement')return false;
  return c.group!=='spending'||livingStandard(c.patched,c.det)?.level!=='below';
 });
 // Shortlist across adjustment types so expensive MC work stays bounded.
 const groups=new Map();
 for(const c of detCandidates)if(!groups.has(c.group)||c.score>groups.get(c.group).score)groups.set(c.group,c);
 // With room to spare, try every step: the useful answer is the largest one that still holds.
 let finalists=mode==='relax'?detCandidates:[...groups.values()].sort((a,b)=>b.score-a.score).slice(0,6);
 if(mode==='improve'&&finalists.length>=2){
  // 집은 한 가지 방법으로만 쓴다. 집 축소와 주택연금은 묶지 않는다
  // 퇴직을 늦춰 다시 일할 기간이 없어지면 퇴직 후 소득은 더해도 뜻이 없다
  const idle=(a,c)=>[a,c].some(x=>x.group==='bridge')&&(p=>retirementStartAge(p)>=sideWorkEndAge(p))(normalizeInput({...input,...a.patch,...c.patch}));
  const a=finalists[0],b=finalists.slice(1).find(c=>!(HOME_GROUPS.includes(a.group)&&HOME_GROUPS.includes(c.group))&&!idle(a,c));
  if(b){
  const patch={...a.patch,...b.patch};
  finalists.push({key:`${a.key}+${b.key}`,label:`${a.label} + ${b.label}`,why:'',patch,burden:a.burden+b.burden,group:'combined',det:calculateScenario(normalizeInput({...input,...patch}))});
  }
 }
 const measure=c=>{
  const mc=runMonteCarlo(normalizeInput({...input,...c.patch}),ASSUMPTIONS,{runs:INSIGHT_MC_RUNS});
  const p=baseSuccessRate/100,q=mc.successRate/100;
  const uncertainty=Math.max(2,Math.ceil(1.96*Math.sqrt((p*(1-p)+q*(1-q))/INSIGHT_MC_RUNS)*100));
  return {key:c.key,label:c.label,why:c.why,patch:c.patch,burden:c.burden,group:c.group,
   delta:mc.successRate-baseSuccessRate,newRate:mc.successRate,baseRate:baseSuccessRate,uncertainty,
   meaningful:Math.abs(mc.successRate-baseSuccessRate)>uncertainty,
   depletionFrom:baseDet.depletionAge,depletionTo:c.det.depletionAge,readinessDelta:c.det.readinessRatio-baseDet.readinessRatio,
   shortYearsFrom:shortYears(baseDet),shortYearsTo:shortYears(c.det),
   shortfallDelta:Math.max(0,-final(baseDet))-Math.max(0,-final(c.det)),
   bridgeReduction:baseDet.bridgeShortfall-c.det.bridgeShortfall,
   worstCashflowChange:Math.min(...c.det.yearlyAssetFlow.map(y=>y.cashflowMonthly))-Math.min(...baseDet.yearlyAssetFlow.map(y=>y.cashflowMonthly)),
  };
 };
 const results=finalists.map(measure);
 // A plan that spends less than the least people need is always offered the step up to it, whatever that does to the success rate.
 const least=poor?leastCandidate(input):null,extra=least?[{...measure(least),levelTo:livingStandard(normalizeInput({...input,...least.patch}),least.det).level}]:[];
 if(mode==='relax'){
  // Candidates come in growing steps, so the last one that holds in each group is the largest.
  const largest=new Map(results.filter(c=>c.newRate>=85&&(c.depletionTo===null||c.depletionFrom!==null)).map(c=>[c.group,c]));
  return {mode,items:[...extra,...largest.values()],tested:detCandidates.length};
 }
 const improved=results.filter(r=>r.delta>r.uncertainty).sort((a,b)=>b.delta-a.delta||a.burden-b.burden);
 if(improved.length)return {mode,items:[...improved,...extra],tested:detCandidates.length};
 return {mode:'improve-weak',items:[...results.filter(r=>r.readinessDelta>=1||r.shortfallDelta>0).sort((a,b)=>b.readinessDelta-a.readinessDelta||b.shortfallDelta-a.shortfallDelta),...extra],tested:detCandidates.length};
}
function leastCandidate(input) {
 const found=leastLivingCost(input);
 if(!found)return null;
 const keys=Object.keys(found.patch),from=[...new Set(keys.map(k=>input[k]))],n=v=>`${v.toLocaleString()}만원`;
 const when=keys.length===2?'퇴직 후':keys[0]==='bridgeLivingCost'?'연금 받기 전':'연금 받는 동안';
 return {key:'least',group:'least',label:'최소 생활비까지 늘리기',burden:0,patch:found.patch,
  why:`${when} 월 ${from.length===1?`${n(from[0])}에서 `:''}${n(found.amount)}으로 늘리면 가장 빠듯한 해에도 최소 생활비가 됩니다.`,
  det:calculateScenario(normalizeInput({...input,...found.patch}))};
}
