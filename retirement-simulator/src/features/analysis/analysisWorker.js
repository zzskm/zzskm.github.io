import { computeAnalysis } from './computeAnalysis.js';
import { findRework } from '../../insights/rework.js';
import { runMonteCarlo } from '../../model/monteCarlo.js';
self.onmessage=({data})=>{
 // Plans to compare need only their success rate, one after another.
 if(data.plans){
  for(const {key,input} of data.plans){let successRate=null;try{successRate=runMonteCarlo(input).successRate;}catch{}self.postMessage({key,successRate});}
  return;
 }
 const reply=part=>self.postMessage({requestId:data.requestId,key:data.key,...part});
 let rate=data.successRate;   // already known when only the slowest part is missing
 if(rate===undefined){
  try {
   const result=computeAnalysis(data.input,mc=>reply({partial:true,mc,insights:null,targets:null}));
   rate=result.mc.successRate;reply(result);
  } catch(error) { reply({error:error.message||'계산에 실패했습니다.'});return; }
 }
 // Last and on its own, so the success rate and the suggestions never wait for it.
 const start=performance.now();
 try { reply({rework:findRework(data.input,rate),reworkMs:Math.round(performance.now()-start)}); }
 catch { reply({reworkFailed:true}); }
};
