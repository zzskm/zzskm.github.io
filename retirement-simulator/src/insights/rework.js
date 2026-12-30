import { runMonteCarlo } from '../model/monteCarlo.js';
import { isAlreadyRetired, retirementStartAge, sideWorkEndAge } from '../model/effectiveInput.js';
import { normalizeInput } from '../state/migration.js';

export const REWORK_GOALS=[70,80,90];
export const REWORK_MAX=500;   // 만원/월
const STEP=10,ROUGH_RUNS=200,EARLY_AGE=55,SHORT_AGE=65;

// Retirement ages worth asking about: the plan's own, and 55 for people who may have to leave earlier.
// Each with the ages work could end: 65 and the plan's own. Nothing is left once those ages have passed.
export function reworkCases(input) {
 const ends=[...new Set([SHORT_AGE,sideWorkEndAge(input)])].sort((a,b)=>a-b);
 const cases=[{retireAge:input.retireAge,early:false}];
 if(input.retireAge>EARLY_AGE&&input.currentAge<EARLY_AGE)cases.push({retireAge:EARLY_AGE,early:true});
 return cases.map(c=>({...c,ends:ends.filter(end=>end>retirementStartAge({...input,retireAge:c.retireAge})&&end<=input.selfLifeExpectancy)})).filter(c=>c.ends.length);
}

// One sentence for the folded card: what it takes to reach the goals from the plan's own retirement age.
// The amounts include what the plan already earns after retirement.
export function reworkSummary(cases, already=0) {
 const own=cases.find(c=>!c.early),early=cases.find(c=>c.early),asked=[own,early].find(c=>c?.rows.length),top=REWORK_GOALS.at(-1);
 if(!asked)return [own&&`이미 성공확률 ${top}% 이상입니다.`,early&&`${early.retireAge}세에 퇴직해도 성공확률 ${top}% 이상입니다.`].filter(Boolean).join(' ');
 const start=asked.early?`${asked.retireAge}세에 퇴직하면 `:'',end=asked.rows[0].options.find(o=>o.income!==null)?.end;
 if(end===undefined)return `${start}월 ${REWORK_MAX}만원을 벌어도 성공확률이 ${asked.rows[0].goal}%가 되지 않습니다.`;
 const reached=asked.rows.map(({goal,options})=>({goal,income:options.find(o=>o.end===end).income})).filter(r=>r.income!==null),[low]=reached,high=reached.at(-1);
 const span=(a,b,unit)=>a===b?`${a}${unit}`:`${a}~${b}${unit}`;
 return `${start}${end}세까지 월 약 ${span(low.income,high.income,'만원')}${already>0?`(지금 넣은 ${already.toLocaleString()}만원 포함)`:''}${asked.early?'을 벌어야':'을 벌면'} 성공확률이 ${span(low.goal,high.goal,'%')}${asked.early?'가 됩니다':'로 오릅니다'}.`;
}

// The smallest monthly income, in steps of 10, that lifts the success rate to each goal not reached yet.
// Runs and seeds are those of the main result, so the plan made from an option has exactly the rate shown here.
export function findRework(input, successRate) {
 const found=[];
 for(const c of reworkCases(input)){
  const own=c.early?{retireAge:c.retireAge}:{};
  const rate=c.early?runMonteCarlo(normalizeInput({...input,...own})).successRate:successRate;
  const goals=REWORK_GOALS.filter(goal=>goal>rate);
  const rows=goals.map(goal=>({goal,options:[]}));
  for(const end of goals.length?c.ends:[]){
   const patchFor=income=>({...own,postRetireSideIncome:income,postRetireWorkUntilAge:end});
   const seen=new Map();
   const rateAt=(income,runs)=>{
    const key=`${income}/${runs}`;
    if(!seen.has(key))seen.set(key,runMonteCarlo(normalizeInput({...input,...patchFor(income)}),undefined,{runs}).successRate);
    return seen.get(key);
   };
   let below=0;
   for(const row of rows){
    // A short run finds the neighbourhood; only full runs decide.
    let lo=below,income=REWORK_MAX;
    while(income-lo>STEP){const mid=Math.round((lo+income)/2/STEP)*STEP;if(rateAt(mid,ROUGH_RUNS)>=row.goal)income=mid;else lo=mid;}
    while(rateAt(income)<row.goal&&income<REWORK_MAX)income+=STEP;
    while(income-STEP>below&&rateAt(income-STEP)>=row.goal)income-=STEP;
    if(rateAt(income)<row.goal){row.options.push({end,income:null});continue;}
    row.options.push({end,income,rate:rateAt(income),patch:patchFor(income)});
    below=income-STEP;
   }
  }
  found.push({...c,retired:isAlreadyRetired(input),rate,rows});
 }
 return found;
}
