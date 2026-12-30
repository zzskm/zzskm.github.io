import { normalizeInput } from './migration.js';
import { rollForwardAges } from './planYear.js';
import { KR_DEFAULTS, UI_RANGES } from '../model/defaults.js';
import { inputProblems } from '../insights/inputProblems.js';
export const WIZARD_DRAFT_PREFIX='retirement-sim-wizard-draft:';
export const WIZARD_LAST_STEP=2;
// Version 1 had five steps: goal, household, income, assets, review.
const STEP_FROM_V1=[0,0,1,2,2];
export function readWizardDraft(id, storage, year) {
 try {
  storage ??= globalThis.localStorage;
  const raw=storage?.getItem(WIZARD_DRAFT_PREFIX+id);if(!raw||raw.length>100000)return null;
  const d=JSON.parse(raw);
  const step=d.version===1?STEP_FROM_V1[d.step]:d.version===2?d.step:null;
  if(!Number.isInteger(step)||step<0||step>WIZARD_LAST_STEP||!d.input||!Array.isArray(d.changed))return null;
  for(const [k,v] of Object.entries(d.input)) if(typeof KR_DEFAULTS[k]==='number'&&(typeof v!=='number'||!Number.isFinite(v)))return null;
  return {...d,step,input:rollForwardAges(d.input,year).input,...(d.base?{base:rollForwardAges(d.base,year).input}:{})};
 }catch{return null;}
}
export function saveWizardDraft(id, state, storage) {
 try {storage ??= globalThis.localStorage;storage.setItem(WIZARD_DRAFT_PREFIX+id,JSON.stringify({...state,version:2}));return true;}catch{return false;}
}
export function removeWizardDraft(id, storage) {
 try {storage ??= globalThis.localStorage;storage.removeItem(WIZARD_DRAFT_PREFIX+id);}catch{}
}
const within=(value,{min,max,typedMax})=>Number.isInteger(value)&&value>=min&&value<=Math.max(max,typedMax??max);
const limits=({min,max,typedMax})=>`${min}~${Math.max(max,typedMax??max)}세`;
export const LIFESPANS=['selfLifeExpectancy','spouseLifeExpectancy'];
export function wizardErrors(input, step) {
 const e={};
 if(step===0) {
  if(!within(input.currentAge,UI_RANGES.currentAge))e.currentAge=`현재 나이는 ${limits(UI_RANGES.currentAge)}로 넣어 주세요.`;
  // A retirement age in the past is valid: the household has already retired.
  if(!within(input.retireAge,UI_RANGES.retireAge))e.retireAge=`퇴직 나이는 ${limits(UI_RANGES.retireAge)}로 넣어 주세요.`;
  // An age beyond the planned lifespan is asked about at the lifespan, which the setup then shows (LIFESPANS).
  if(!e.currentAge&&!e.retireAge)for(const p of inputProblems(input))if(p.kind==='stop')e[p.field]=p.text;
 }
 if(step===0&&input.spouseEnabled&&!within(input.spouseRetireAge,UI_RANGES.spouseRetireAge))e.spouseRetireAge=`배우자 퇴직 나이는 ${limits(UI_RANGES.spouseRetireAge)}로 넣어 주세요.`;
 if(step===1&&input.selfNpInputMode==='manual'&&input.selfNpManualMonthly<0)e.selfNpManualMonthly='연금 예상액은 0 이상이어야 합니다.';
 if(step===2&&input.housingMode==='jeonse'&&input.deposit<=0)e.deposit='전세 보증금을 넣어 주세요.';
 return e;
}
export function applyWizardDraft(initial,draft,fields) {
 const patch=Object.fromEntries(fields.filter(k=>k in KR_DEFAULTS).map(k=>[k,draft[k]]));
 return normalizeInput({...initial,...patch,_sources:{...initial._sources,...Object.fromEntries(Object.keys(patch).map(k=>[k,'user']))}});
}
