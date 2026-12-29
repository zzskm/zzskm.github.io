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
