import {useEffect,useState} from 'react';
import {createLRU,simulationKey} from '../../model/cache.js';

// 이 창에서 한 번 계산한 몬테카를로 결과. 계획을 오가도 다시 계산하지 않는다. null은 계산하지 못한 값이다
const known=createLRU(200);
export const knownChance=key=>known.get(key);
export const rememberChance=(key,mc)=>known.set(key,mc);

// 비교하는 계획의 성공확률. 지금 보는 계획은 useAnalysis가 계산하므로 나머지만 worker에서 하나씩 센다.
// ready: 지금 보는 계획이 먼저다. 그 성공확률이 나온 뒤에 시작한다
// 돌려주는 함수의 값: 숫자, undefined(계산 중), null(계산하지 못함)
export function usePlanRates(plans,activeId,ready) {
 const [,redraw]=useState(0);
 const others=plans.filter(p=>p.id!==activeId).map(({input})=>({key:simulationKey(input),input}));
 useEffect(()=>{
  const missing=others.filter(p=>known.get(p.key)===undefined);
  if(!ready||!missing.length)return;
  let worker,left=missing.length;
  const done=(key,mc)=>{known.set(key,mc);redraw(n=>n+1);};
  const giveUp=()=>{worker?.terminate();for(const p of missing)if(known.get(p.key)===undefined)done(p.key,null);};
  try {
   worker=new Worker(new URL('./analysisWorker.js',import.meta.url),{type:'module'});
   worker.onmessage=({data})=>{done(data.key,data.mc);if(--left===0)worker.terminate();};
   worker.onerror=giveUp;
   worker.postMessage({plans:missing});
  } catch { giveUp(); }
  return ()=>worker?.terminate();
 },[ready,others.map(p=>p.key).join('\n')]);
 return input=>{const mc=known.get(simulationKey(input));return mc&&mc.successRate;};
}
