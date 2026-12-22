import React from 'react';
import { NumericField } from './NumericField.jsx';
import { UI_RANGES } from '../model/defaults.js';
import { ASSUMPTIONS } from '../model/assumptions.js';
import { homePlan, homePlanPatch, retirementStartAge } from '../model/effectiveInput.js';
import { fmt만원 } from '../utils/formatting.js';

const PLANS=[['none','그대로 살기'],['downsize','집 축소'],['pension','주택연금']];
export const homePlanSummary=input=>({none:'그대로 살기',downsize:`${input.downsizeAge}세 집 축소`,pension:`${input.homePensionAge}세 주택연금`})[homePlan(input)];

// One choice for the home: it cannot be sold down and mortgaged for a pension at the same time.
export function HomePlanFields({input,result,onChange,onPatch}) {
 const plan=homePlan(input);
 return <>
  <div className="flex gap-1 mb-3" role="group" aria-label="노후 집 활용">
   {PLANS.map(([mode,label])=><button key={mode} type="button" aria-pressed={plan===mode} onClick={()=>onPatch(homePlanPatch(mode))}
    className={`flex-1 px-1 py-2 rounded-lg border text-xs font-medium transition-colors ${plan===mode?'border-slate-800 bg-slate-900 text-white':'border-slate-200 text-slate-600 hover:border-slate-300'}`}>{label}</button>)}
  </div>
  {plan==='downsize'&&<>
   <NumericField label="매각 나이" value={input.downsizeAge} min={retirementStartAge(input)} max={input.selfLifeExpectancy-1} step={1} unit="세" fieldKey="downsizeAge" onChange={onChange('downsizeAge')} format={v=>`${v}세`} />
   <NumericField label="매각 후 보유비율" value={input.downsizeRatio} {...UI_RANGES.downsizeRatio} fieldKey="downsizeRatio" onChange={onChange('downsizeRatio')} format={v=>`${Math.round(v*100)}%`} hint="0.6이면 집값의 60%짜리 집으로 옮기고 40%를 현금으로 만듭니다." />
  </>}
  {plan==='pension'&&<>
   <NumericField label="주택연금 시작 나이 (본인)" value={input.homePensionAge} {...UI_RANGES.homePensionAge} max={input.selfLifeExpectancy} fieldKey="homePensionAge" onChange={onChange('homePensionAge')} format={v=>`${v}세`} />
   <HomePensionResult input={input} result={result}/>
  </>}
 </>;
}

function HomePensionResult({input,result}) {
 const hp=result.homePension;
 if(!hp)return <p role="status" className="text-xs text-amber-800 mb-3">계획 기간 안에 시작하지 않습니다. 시작 나이를 확인해 주세요.</p>;
 if(!hp.eligible)return <p role="status" className="text-xs text-red-700 mb-3">주택연금을 반영하지 않았습니다. {hp.reason}</p>;
 const rows=result.yearlyAssetFlow,at=age=>rows.find(y=>y.age===age),last=rows.at(-1),later=at(hp.age+15);
 return <div role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-3 mb-3 text-xs text-slate-700 space-y-1">
  <p><b className="text-sm">월 {Math.round(hp.monthly).toLocaleString()}만원</b> (오늘 가치){hp.age>input.homePensionAge?' · 지금부터 받습니다':''}{input.spouseEnabled?` · 부부 중 어린 쪽 ${hp.youngerAge}세 기준`:''}</p>
  {hp.monthly<hp.fullMonthly-0.5&&<p>남은 주택대출을 주택연금으로 갚아 월 {Math.round(hp.fullMonthly).toLocaleString()}만원보다 적습니다.</p>}
  <p>받는 금액은 고정이라 물가만큼 가치가 줄어듭니다.{later?` ${later.age}세에는 오늘 가치로 월 ${later.homePensionMonthly.toLocaleString()}만원입니다.`:''}</p>
  <p>{last.age}세에 남는 집값은 약 {fmt만원(Math.max(0,last.houseValue-last.homePensionLoan))}입니다 (집값 {fmt만원(last.houseValue)}, 갚을 돈 {fmt만원(last.homePensionLoan)}).</p>
  <p className="text-[11px] text-slate-500">한 사람이 먼저 떠나도 같은 금액을 받습니다. 대출은 연 {(ASSUMPTIONS.homePension.loanGrowthRate*100).toFixed(2)}%로 늘고, 집값을 넘는 빚은 갚지 않습니다. 실제 금액은 한국주택금융공사에서 확인하세요.</p>
 </div>;
}
