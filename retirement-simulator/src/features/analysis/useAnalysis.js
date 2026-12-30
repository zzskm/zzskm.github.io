import {useEffect,useRef,useState} from 'react';
import {createLRU,simulationKey} from '../../model/cache.js';
import {runMonteCarlo} from '../../model/monteCarlo.js';
import {knownChance,rememberChance} from './usePlanRates.js';

const PARTS=['mc','insights','targets','rework'],FAILED='성공확률과 조정안을 계산하지 못했습니다.';
const cache=createLRU(12);   // 입력마다 끝난 분석

// 지금 보는 계획의 분석. mc, insights, targets, rework마다 {value,input,busy,failed}를 돌려준다. input은 value를 계산한 입력이다.
// 값을 고치면 새 값이 나올 때까지 같은 계획의 앞선 값을 busy로 남긴다. 화면이 비었다가 다시 차지 않게 하려는 것이고,
// 다른 계획의 값은 남기지 않는다. enabled가 아니면 계산하지 않는다(앞뒤가 안 맞는 입력)
export function useAnalysis(planId,input,enabled=true) {
 const key=simulationKey(input);
 const [last,setLast]=useState({planId,parts:{}}),[failure,setFailure]=useState(null),[retry,setRetry]=useState(0);
 const editing=useRef(null);
 useEffect(()=>{
  // 고치는 동안에는 잠깐 기다렸다가 한 번만 계산한다. 계획을 열거나 바꿨을 때는 바로 시작한다
  const wait=editing.current===planId?300:0;
  editing.current=planId;
  setFailure(null);
  if(!enabled)return;
  let worker,cancelled=false,done=cache.get(key);
  const keep=data=>setLast(prev=>{
   const parts=prev.planId===planId?{...prev.parts}:{};
   for(const name of PARTS)if(data[name])parts[name]={key,input,value:data[name]};
   return {planId,parts};
  });
  const fail=(message,only)=>{if(!cancelled)setFailure({key,message,only});worker?.terminate();};
  const chance=done?.mc??knownChance(key);   // 계획 비교에서 이미 센 성공확률도 앞선 값으로 남긴다
  if(chance)keep({mc:chance,...done});
  if(done?.rework)return;
  const timer=setTimeout(()=>{
   // Older browsers retain deterministic results and a smaller MC run.
   if(typeof Worker==='undefined'){
    keep({mc:runMonteCarlo(input,undefined,{runs:200})});
    fail('이 브라우저에서는 성공확률만 간단히 계산했습니다. 조정안은 최신 브라우저에서 볼 수 있습니다.');return;
   }
   try {
    worker=new Worker(new URL('./analysisWorker.js',import.meta.url),{type:'module'});
    worker.onmessage=({data})=>{
     if(cancelled)return;
     if(data.error){console.error(data.error);return fail(FAILED);}
     if(data.reworkFailed)return fail(null,'rework');
     if(data.mc)rememberChance(key,data.mc);
     keep(data);
     if(data.partial)return;
     done={...done,...data};cache.set(key,done);
     if(done.rework)worker.terminate();
    };
    worker.onerror=()=>fail(FAILED);
    worker.postMessage({input,successRate:done?.mc.successRate});
   }catch{fail(FAILED);}
  },wait);
  return ()=>{cancelled=true;clearTimeout(timer);worker?.terminate();};
 },[planId,key,retry,enabled]);

 const cached=cache.get(key),mine=last.planId===planId?last.parts:{},failed=failure?.key===key?failure:null;
 const part=name=>{
  const now=cached?.[name]??(mine[name]?.key===key?mine[name].value:name==='mc'?knownChance(key):null);
  if(now||!enabled)return {value:now??null,input,busy:false,failed:false};
  if(failed&&(!failed.only||failed.only===name))return {value:null,input,busy:false,failed:true};
  return {value:mine[name]?.value??null,input:mine[name]?.input??input,busy:true,failed:false};
 };
 return {...Object.fromEntries(PARTS.map(name=>[name,part(name)])),error:failed?.message??null,retry:()=>setRetry(n=>n+1)};
}
