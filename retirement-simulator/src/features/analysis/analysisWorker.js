import { computeAnalysis } from './computeAnalysis.js';
self.onmessage=({data})=>{
 const reply=part=>self.postMessage({requestId:data.requestId,key:data.key,...part});
 try { reply(computeAnalysis(data.input,mc=>reply({partial:true,mc,insights:null,targets:null}))); }
 catch(error) { reply({error:error.message||'계산에 실패했습니다.'}); }
};
