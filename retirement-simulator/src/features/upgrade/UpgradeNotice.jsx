import React, { useEffect, useState } from 'react';

const ageText=r=>r.depletionAge===null?'부족 없음':`${r.depletionAge}세`;
const Change=({label,from,to})=><p className="text-sm">{label} <span className="text-slate-600 num">{from}</span> → <b className="num">{to}</b></p>;

// Shown once to people who saved plans before this model version. The plans are the ones read at start-up.
export function UpgradeNotice({plans,onClose}) {
 const [results,setResults]=useState({});
 const [failed,setFailed]=useState(typeof Worker==='undefined');
 useEffect(()=>{
  if(typeof Worker==='undefined')return;
  let worker;
  try {
   worker=new Worker(new URL('./upgradeWorker.js',import.meta.url),{type:'module'});
   worker.onmessage=({data})=>setResults(prev=>({...prev,[data.id]:data}));
   worker.onerror=()=>setFailed(true);
   worker.postMessage({plans:plans.map(({id,input})=>({id,input}))});
  } catch { setFailed(true); }
  return ()=>worker?.terminate();
 },[plans]);
 return <section aria-label="계산 방식 변경 안내" className="rounded-xl border border-blue-200 bg-blue-50 p-4 space-y-3">
  <div>
   <h2 className="text-sm font-semibold text-slate-900">계산 방식을 바꿨습니다. 저장된 계획의 결과가 달라집니다.</h2>
   <p className="text-[13px] text-slate-700 mt-1">입력한 값은 그대로입니다. 이전 결과와 새 결과를 비교해 보세요. 이 안내는 닫으면 다시 나오지 않습니다.</p>
  </div>
  {failed?<p className="text-[13px] text-slate-700">이전 결과를 계산하지 못했습니다. 바뀐 내용은 'ⓘ 가정'에서 볼 수 있습니다.</p>:
  <ul className="space-y-2 max-h-96 overflow-y-auto">{plans.map(plan=>{
   const c=results[plan.id]?.comparison;
   return <li key={plan.id} className="rounded-lg border border-blue-100 bg-white p-3" data-upgrade-plan={plan.id}>
    <h3 className="text-sm font-semibold text-slate-900 mb-1">{plan.name}</h3>
    {!c?<p className="text-[13px] text-slate-600" role="status">{results[plan.id]?.failed?'이 계획은 비교하지 못했습니다.':'이전 결과를 계산하는 중입니다…'}</p>:<>
     <Change label="처음 부족해지는 나이" from={ageText(c.before)} to={ageText(c.after)}/>
     <Change label="성공확률" from={`${c.before.successRate}%`} to={`${c.after.successRate}%`}/>
     {c.reasons.length>0&&<details className="mt-1"><summary className="text-[13px] text-blue-800 cursor-pointer py-3">바뀐 이유 {c.reasons.length}가지</summary>
      <ul className="text-[13px] text-slate-700 space-y-1.5 mt-1">{c.reasons.map(r=><li key={r.label}>
       <b>{r.label}</b> <span className="num">{r.from.toLocaleString()}만원 → {r.to.toLocaleString()}만원</span><br/>{r.why}
      </li>)}</ul>
     </details>}
    </>}
   </li>;})}</ul>}
  <button type="button" onClick={onClose} className="rounded-md bg-slate-900 text-white px-4 py-2 text-sm">확인했습니다</button>
 </section>;
}
