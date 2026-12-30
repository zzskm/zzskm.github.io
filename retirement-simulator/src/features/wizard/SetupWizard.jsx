import React, { useMemo, useState, useEffect, useCallback } from 'react';
import { calculateScenario } from '../../model/cashflow.js';
import { FieldContext } from '../../components/NumericField.jsx';
import { useModalBehavior } from '../../components/Modal.jsx';
import { readWizardDraft, saveWizardDraft, removeWizardDraft, wizardErrors, applyWizardDraft, LIFESPANS, WIZARD_LAST_STEP } from '../../state/wizardDraft.js';
import { currentMonth, withBalanceMonth } from '../../state/planYear.js';
import { statusText } from '../../insights/conclusion.js';
import { HOUSEHOLD_PRESETS, createHouseholdPresetInput } from '../comparison/householdPresets.js';
import { FamilyFields, IncomeFields, SpendingFields, AssetFields, HousingFields } from '../inputs/CoreFields.jsx';

const STEPS=['나와 가족','벌고 쓰는 돈','가진 것과 빚'];
const Heading=({children})=><h3 className="text-base font-semibold text-slate-900 mt-4 mb-2 first:mt-0">{children}</h3>;

export function SetupWizard({ initial, scenarioId, onComplete, onClose }) {
 const [saved]=useState(()=>readWizardDraft(scenarioId));
 const [step,setStep]=useState(saved?.step??0);
 const [base,setBase]=useState(saved?.base??initial);
 const [selectedPreset,setSelectedPreset]=useState(saved?.selectedPreset??'');
 const [draft,setDraft]=useState(saved?.input??initial);
 const [changed,setChanged]=useState(saved?.changed??[]);
 const [saveError,setSaveError]=useState(false);
 const [invalidDrafts,setInvalidDrafts]=useState({});
 const reportValidity=useCallback((key, invalid)=>setInvalidDrafts(prev=>{
  if (!!prev[key] === invalid) return prev;
  const next={...prev};if(invalid)next[key]=true;else delete next[key];return next;
 }),[]);
 const closeRef=useModalBehavior(onClose);
 useEffect(()=>{setSaveError(!saveWizardDraft(scenarioId,{step,input:draft,base,selectedPreset,changed}));},
   [scenarioId,step,draft,base,selectedPreset,changed]);
 const choosePreset=id=>{
  const next=id?{...createHouseholdPresetInput(id),balanceMonth:currentMonth()}:initial;
  setBase(next);setDraft(next);setChanged([]);setInvalidDrafts({});setSelectedPreset(id);
 };
 const set=k=>v=>{const patch=withBalanceMonth(draft,{[k]:v});setDraft(prev=>({...prev,...patch}));setChanged(prev=>[...new Set([...prev,...Object.keys(patch)])]);};
 // 단계를 바꾸면 창 맨 위에서 다시 시작한다. 초점이 '다음' 단추에 남으면 두 번 눌렀을 때 한 단계를 건너뛴다
 const go=n=>{setStep(n);const dialog=closeRef.current?.closest('[role="dialog"]');dialog?.scrollTo({top:0});dialog?.focus({preventScroll:true});};
 const input=applyWizardDraft(base,draft,changed);
 const result=useMemo(()=>calculateScenario(input),[base,draft,changed]);
 const last=step===WIZARD_LAST_STEP,errors=wizardErrors(draft,step);
 // 마지막 단계에서는 앞 단계에 남은 문제도 함께 알린다
 const earlier=last?Array.from({length:step},(_,n)=>Object.values(wizardErrors(input,n))).flat():[];
 const blocked=Object.keys(errors).length>0||earlier.length>0||Object.values(invalidDrafts).some(Boolean);
 const finish=()=>{if(blocked)return;onComplete(input);removeWizardDraft(scenarioId);};
 const fields={input:draft,onChange:set};
 return <FieldContext.Provider value={{input:draft,errors,onValidityChange:reportValidity}}>
  <div className="wizard-overlay" onClick={onClose}><div className="wizard-card break-keep outline-none" role="dialog" tabIndex={-1} aria-modal="true" aria-labelledby="wizard-title wizard-step" onClick={e=>e.stopPropagation()}>
   <div className="flex justify-between items-center"><h2 id="wizard-title" className="font-semibold text-lg">빠른 설정</h2><button type="button" ref={closeRef} onClick={onClose} aria-label="빠른 설정 닫기" className="w-11">✕</button></div>
   <p id="wizard-step" className="text-sm text-slate-600 mb-2">{step+1}/{STEPS.length} · {STEPS[step]}{saved?' · 쓰던 내용부터 이어서':''}</p>
   <progress value={step+1} max={STEPS.length} className="block w-full h-2 mb-3" aria-label="설정 진행"/>
   {saveError&&<p role="alert" className="text-red-700 text-sm mb-3">쓰던 내용을 저장하지 못했습니다. 이 창을 닫으면 입력을 잃을 수 있습니다.</p>}
   {step===0&&<><PresetChoice value={selectedPreset} onChange={choosePreset}/><FamilyFields {...fields} lifespans={LIFESPANS.filter(k=>errors[k]||changed.includes(k))}/></>}
   {step===1&&<><Heading>버는 돈</Heading><IncomeFields {...fields}/><Heading>쓰는 돈</Heading><SpendingFields {...fields}/></>}
   {step===2&&<><Heading>가진 돈</Heading><AssetFields {...fields}/><Heading>집과 대출</Heading><HousingFields {...fields}/>
     {earlier.map(msg=><p key={msg} role="alert" className="text-sm text-red-700 mb-2">{msg}</p>)}
     <p data-wizard-result aria-live="polite" className="rounded-md bg-slate-50 border border-slate-200 p-3 text-sm text-slate-800">이대로면 수익률이 일정할 때 <b>{statusText(result)}</b>입니다. 물가, 의료비, 간병비 같은 나머지는 기본 가정을 쓰고, 입력 화면의 세부 설정에서 바꿀 수 있습니다.</p></>}
   <div className="flex justify-between items-center gap-2 mt-4"><button type="button" disabled={step===0} onClick={()=>go(step-1)} className="border border-slate-300 rounded-md px-4 py-2 disabled:opacity-30">이전</button>{last?<button type="button" disabled={blocked} onClick={finish} className="bg-slate-900 text-white rounded-md px-4 py-2 disabled:opacity-30">계획에 반영</button>:<button type="button" disabled={blocked} onClick={()=>go(step+1)} className="bg-slate-900 text-white rounded-md px-5 py-2 disabled:opacity-30">다음</button>}</div>
  </div></div>
 </FieldContext.Provider>;
}

function PresetChoice({value,onChange}) {
 const preset=HOUSEHOLD_PRESETS.find(p=>p.id===value);
 return <div className="rounded-md bg-slate-50 border border-slate-200 p-3 mb-4 text-sm leading-snug text-slate-700">
  <label htmlFor="household-wizard-preset" className="block text-sm font-medium text-slate-800 mb-1">비슷한 가구의 예시로 시작 (선택)</label>
  <select id="household-wizard-preset" value={value} onChange={e=>onChange(e.target.value)} className="w-full bg-white border border-field rounded-md px-2 py-2 text-sm">
   <option value="">지금 계획의 값에서 시작</option>
   {HOUSEHOLD_PRESETS.map(p=><option key={p.id} value={p.id}>{p.label} · {p.size}인 가구</option>)}
  </select>
  {preset&&<div className="mt-2 space-y-1">
   <p>{preset.description}입니다. 소득은 2026년 기준 중위소득 월 {(preset.medianMonthlyWon/10000).toFixed(1)}만원(세전), 생활비는 월 {preset.living}만원, 퇴직 후 {preset.retirement}만원입니다.</p>
   <p className="text-[13px]">생활비는 가구원 수별 지출 통계로 추정했고 집과 자산은 지어낸 값입니다. <a className="underline" target="_blank" rel="noopener noreferrer" href="https://www.mohw.go.kr/menu.es?mid=a10708010300">중위소득 출처: 보건복지부</a></p>
   <p>끝까지 마치면 지금 계획의 모든 값이 이 예시로 바뀝니다.</p>
  </div>}
 </div>;
}
