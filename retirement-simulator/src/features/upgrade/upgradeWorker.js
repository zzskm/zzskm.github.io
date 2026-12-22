import { comparePlan } from './comparePlan.js';
self.onmessage=({data})=>{
 for(const {id,input} of data.plans){
  try { self.postMessage({id,comparison:comparePlan(input)}); }
  catch { self.postMessage({id,failed:true}); }
 }
};
