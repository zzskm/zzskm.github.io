import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { CURRENT_YEAR } from '../../src/model/assumptions.js';
import { rollForwardAges } from '../../src/state/planYear.js';
import { normalizeInput } from '../../src/state/migration.js';
import { loadInitial, saveScenarios, LS_KEY } from '../../src/state/scenarioStore.js';
import { parseBackup, serializeBackup } from '../../src/state/backup.js';
import { readWizardDraft, saveWizardDraft } from '../../src/state/wizardDraft.js';

const storage=(data={})=>({data,getItem:k=>data[k]??null,setItem:(k,v)=>{data[k]=v;},removeItem:k=>{delete data[k];}});
const {asOfYear:_,...unstamped}=normalizeInput(KR_DEFAULTS);
const ABSOLUTE=['retireAge','selfPensionStartAge','selfLifeExpectancy','spouseRetireAge','spousePensionStartAge','spouseLifeExpectancy','downsizeAge'];
const payload=input=>JSON.stringify({scenarios:[{id:'s',name:'내 계획',input}],activeId:'s'});

test('ages move once by the elapsed years and nothing else changes',()=>{
 for(const [year,years] of [[2026,0],[2027,1],[2029,3]]){
  const before=JSON.stringify(unstamped),{input,years:moved}=rollForwardAges(unstamped,year);
  assert.equal(moved,years);assert.equal(input.asOfYear,year);
  assert.equal(input.currentAge,40+years);assert.equal(input.spouseCurrentAge,38+years);
  for(const key of [...ABSOLUTE,'savingsBalance','investmentBalance','selfCurrentSalary','children'])assert.deepEqual(input[key],unstamped[key],key);
  assert.equal(JSON.stringify(unstamped),before);
  const again=rollForwardAges(input,year);assert.equal(again.years,0);assert.deepEqual(again.input,input);
 }
});
test('a stamp later than this year is left alone, and an unusable stamp means 2026',()=>{
 const later={...unstamped,asOfYear:2031};
 assert.deepEqual(rollForwardAges(later,2027),{input:later,years:0});
 for(const asOfYear of [undefined,null,'2020',2020,2026.5,NaN])assert.equal(rollForwardAges({...unstamped,asOfYear},2028).input.currentAge,42);
});
test('current and legacy storage are moved, saved and not moved again',()=>{
 for(const key of [LS_KEY,'retirement-sim-v4','retirement-sim-v3-stepwise','retirement-sim-v2'])for(const [year,age] of [[2027,41],[2029,43]]){
  const st=storage({[key]:payload(unstamped)}),loaded=loadInitial(st,year);
  assert.equal(loaded.agesUpdated,true);assert.equal(loaded.scenarios[0].input.currentAge,age);
  assert.ok(saveScenarios(loaded.scenarios,loaded.activeId,st));
  const next=loadInitial(st,year);
  assert.equal(next.agesUpdated,false);assert.deepEqual(next.scenarios,loaded.scenarios);
  assert.equal(loadInitial(st,year+1).scenarios[0].input.currentAge,age+1);
 }
});
test('legacy plans without a stored age follow the 2026 default',()=>{
 const loaded=loadInitial(storage({'retirement-sim-v2':payload({currentSalary:3600})}),2028);
 assert.equal(loaded.scenarios[0].input.currentAge,KR_DEFAULTS.currentAge+2);
});
test('a plan opened in its own year keeps its ages without a notice',()=>{
 const loaded=loadInitial(storage({[LS_KEY]:payload(unstamped)}),2026);
 assert.equal(loaded.agesUpdated,false);assert.equal(loaded.scenarios[0].input.currentAge,40);assert.equal(loaded.scenarios[0].input.asOfYear,2026);
 assert.equal(loadInitial(storage(),CURRENT_YEAR).agesUpdated,false);
});
test('JSON backups are moved on import and round trip',()=>{
 const restored=parseBackup(payload(unstamped),2029);
 assert.equal(restored.agesUpdated,true);assert.equal(restored.scenarios[0].input.currentAge,43);
 const again=parseBackup(serializeBackup(restored.scenarios,'s'),2029);
 assert.equal(again.agesUpdated,false);assert.deepEqual(again.scenarios[0].input,restored.scenarios[0].input);
});
test('an unfinished quick setup draft is moved together with its base',()=>{
 const st=storage();saveWizardDraft('s',{step:2,input:{...unstamped,currentAge:50},base:unstamped,changed:['currentAge']},st);
 const draft=readWizardDraft('s',st,2027);
 assert.equal(draft.input.currentAge,51);assert.equal(draft.base.currentAge,41);assert.equal(draft.input.asOfYear,2027);
 saveWizardDraft('s',draft,st);assert.equal(readWizardDraft('s',st,2027).input.currentAge,51);
});

test('a valid backup is not refused only because its ages have grown past the planned lifespan',()=>{
 const old={...unstamped,currentAge:89,retireAge:60,selfLifeExpectancy:90};
 assert.equal(parseBackup(payload(old),2029).scenarios[0].input.currentAge,92);
 const spouse={...unstamped,spouseEnabled:false,spouseCurrentAge:100};
 assert.equal(parseBackup(payload(spouse),2027).scenarios[0].input.spouseCurrentAge,101);
 assert.throws(()=>parseBackup(payload({...old,currentAge:90}),2029),/계획 수명/);
});
