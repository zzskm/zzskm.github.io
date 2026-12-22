import React from 'react';
import { NumericField } from './NumericField.jsx';
import { Toggle } from './Section.jsx';
import { UI_RANGES } from '../model/defaults.js';
import { ASSUMPTIONS } from '../model/assumptions.js';

// The only age-based change to the entered living cost, shown next to it with the resulting amount.
export function LateLifeCutField({input,onChange,slider=true}) {
 const {lateLifeAge}=ASSUMPTIONS.lifeCycle,base=input.retirementLivingCost;
 const preview=cut=>cut>0
  ?`${lateLifeAge}세부터 월 ${Math.round(base*(1-cut/100)).toLocaleString()}만원 (${base.toLocaleString()}만원에서 ${Math.round(base*cut/100).toLocaleString()}만원 줄임)`
  :`${lateLifeAge}세가 넘어도 월 ${base.toLocaleString()}만원을 그대로 씁니다.`;
 return <NumericField label={`${lateLifeAge}세부터 생활비 줄이기`} fieldKey="lateLifeSpendingCut" value={input.lateLifeSpendingCut}
  {...UI_RANGES.lateLifeSpendingCut} onChange={onChange} format={preview} slider={slider} />;
}

const span=(end,years)=>years>=1?(years===1?`${end}세`:`${end-years+1}~${end}세`):null;
export function CareFields({input,onChange}) {
 const own=span(input.selfLifeExpectancy,input.careYears),spouse=input.spouseEnabled?span(input.spouseLifeExpectancy,input.careYears):null;
 return <>
  <Toggle label="간병비 반영" value={input.careEnabled} onChange={onChange('careEnabled')} hint="요양원·간병인처럼 생애 마지막에 드는 돈을 의료비와 따로 더합니다." />
  {input.careEnabled&&<>
   <NumericField label="간병 기간 (생애 마지막, 1인)" fieldKey="careYears" value={input.careYears} {...UI_RANGES.careYears} onChange={onChange('careYears')}
    hint={own?`본인 ${own}${spouse?`, 배우자 ${spouse}`:''}에 더합니다.`:'0년이면 간병비를 더하지 않습니다.'} />
   <NumericField label="간병비 (1인)" fieldKey="careMonthlyCost" value={input.careMonthlyCost} {...UI_RANGES.careMonthlyCost} onChange={onChange('careMonthlyCost')} showAnnual
    hint={ASSUMPTIONS.lifeCycle.careCostNote} />
  </>}
 </>;
}
