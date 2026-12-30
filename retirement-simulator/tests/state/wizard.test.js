import test from 'node:test';
import assert from 'node:assert/strict';
import {readWizardDraft,saveWizardDraft,removeWizardDraft,wizardErrors,applyWizardDraft} from '../../src/state/wizardDraft.js';
import {KR_DEFAULTS} from '../../src/model/defaults.js';
const store=()=>{const data={};return {getItem:k=>data[k]??null,setItem:(k,v)=>{data[k]=v;},removeItem:k=>{delete data[k];}};};
test('wizard interruption resumes draft and step for the correct scenario',()=>{
 const storage=store();const d={step:2,input:KR_DEFAULTS,changed:['retireAge']};
 assert.ok(saveWizardDraft('a',d,storage));assert.equal(readWizardDraft('a',storage).step,2);assert.equal(readWizardDraft('b',storage),null);removeWizardDraft('a',storage);assert.equal(readWizardDraft('a',storage),null);
});
test('selective wizard merge retains unrelated and excluded settings',()=>{
 const base={...KR_DEFAULTS,investmentReturnRate:4.2};
 const merged=applyWizardDraft(base,{...base,retireAge:62,savingsBalance:9999},['retireAge']);
 assert.equal(merged.retireAge,62);assert.equal(merged.savingsBalance,base.savingsBalance);assert.equal(merged.investmentReturnRate,4.2);assert.equal(merged._sources.retireAge,'user');
});
test('an age beyond the planned lifespan is asked about at the lifespan, for both people',()=>{
 const at=patch=>wizardErrors({...KR_DEFAULTS,...patch},0);
 assert.deepEqual(Object.keys(at({currentAge:95})),['selfLifeExpectancy']);assert.match(at({currentAge:95}).selfLifeExpectancy,/현재 나이\(95세\)보다 많아야 합니다\. 지금은 90세/);
 assert.deepEqual(Object.keys(at({retireAge:75,selfLifeExpectancy:72})),['selfLifeExpectancy']);
 assert.deepEqual(Object.keys(at({spouseCurrentAge:92})),['spouseLifeExpectancy']);assert.deepEqual(at({spouseEnabled:false,spouseCurrentAge:92}),{});
 assert.deepEqual(at({currentAge:95,selfLifeExpectancy:100}),{});
 // A wrong age is the first thing to mend, so it is the only message.
 assert.deepEqual(Object.keys(at({currentAge:101})),['currentAge']);
});
test('wizard validation blocks invalid household and ages',()=>{
 for(const retireAge of [24,76,60.5])assert.ok(wizardErrors({...KR_DEFAULTS,retireAge},0).retireAge);
 assert.deepEqual(wizardErrors({...KR_DEFAULTS,retireAge:30},0),{}); // already retired
 assert.ok(wizardErrors({...KR_DEFAULTS,spouseRetireAge:20},0).spouseRetireAge);
 assert.ok(wizardErrors({...KR_DEFAULTS,housingMode:'jeonse',deposit:0},2).deposit);
 assert.deepEqual(wizardErrors(KR_DEFAULTS,0),{});
});
test('a draft from the five-step setup opens at the step that now holds the same questions',()=>{
 for(const [before,after] of [[0,0],[1,0],[2,1],[3,2],[4,2]]){
  const storage=store();storage.setItem('retirement-sim-wizard-draft:a',JSON.stringify({version:1,step:before,input:KR_DEFAULTS,changed:['retireAge']}));
  assert.equal(readWizardDraft('a',storage).step,after);assert.deepEqual(readWizardDraft('a',storage).changed,['retireAge']);
 }
 const storage=store();
 for(const bad of [{version:1,step:5},{version:2,step:3},{version:3,step:0},{version:2,step:-1}]){
  storage.setItem('retirement-sim-wizard-draft:a',JSON.stringify({input:KR_DEFAULTS,changed:[],...bad}));assert.equal(readWizardDraft('a',storage),null);
 }
});
