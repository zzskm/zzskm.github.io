import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ASSUMPTIONS } from '../../src/model/assumptions.js';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { parseBackup, serializeBackup } from '../../src/state/backup.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { runMonteCarlo } from '../../src/model/monteCarlo.js';
import * as v6 from '../../src/model/archive/v6.js';
import { comparePlan } from '../../src/features/upgrade/comparePlan.js';

// What a v6 screen had stored: its own normalized input without any v7 field.
const saved=patch=>JSON.parse(JSON.stringify(v6.normalizeInput({...v6.KR_DEFAULTS,...patch})));

test('a plan saved by v6 opens with the new settings at their defaults',()=>{
 const old=saved({}),input=normalizeInput(old);
 for(const key of ['lateLifeSpendingCut','careEnabled','careYears','careMonthlyCost','serviceYears','homePensionEnabled'])assert.equal(key in old,false,key);
 assert.equal(input.lateLifeSpendingCut,ASSUMPTIONS.lifeCycle.lateLifeSpendingCutDefault);
 assert.equal(input.careEnabled,true);assert.equal(input.careYears,ASSUMPTIONS.lifeCycle.careYearsDefault);
 assert.equal(input.homePensionEnabled,false);
 for(const key of Object.keys(old))assert.deepEqual(input[key],old[key],key);
});
test('a v6 plan without medical costs opens without care costs too',()=>{
 assert.equal(normalizeInput(saved({applyMedicalCost:false})).careEnabled,false);
 assert.equal(normalizeInput({...saved({applyMedicalCost:false}),careEnabled:true}).careEnabled,true);
});
test('the notice compares each plan with the frozen model and says what changed',()=>{
 const input=normalizeInput(saved({retireAge:63,includeSeveranceLumpSum:true})),c=comparePlan(input,{runs:100});
 const before=v6.calculateScenario(v6.normalizeInput(input)),after=calculateScenario(input);
 assert.equal(c.from,'kr-v6-2026-10');assert.equal(c.to,ASSUMPTIONS.version);
 assert.equal(c.before.depletionAge,before.depletionAge);assert.equal(c.after.depletionAge,after.depletionAge);
 assert.equal(c.before.successRate,v6.runMonteCarlo(v6.normalizeInput(input),undefined,{runs:100}).successRate);
 assert.equal(c.after.successRate,runMonteCarlo(input,undefined,{runs:100}).successRate);
 const labels=c.reasons.map(r=>r.label);
 for(const label of ['75세 이후 평균 월 생활비','75세 이후 평균 월 의료비','75세 이후 평균 월 간병비','75세 이후 평균 월 주거비','본인 국민연금 (월)','퇴직 전 평균 월 실수령액','퇴직 시 금융자산'])assert.ok(labels.includes(label),label);
 assert.ok(c.reasons.every(r=>Number.isFinite(r.from)&&Number.isFinite(r.to)&&r.from!==r.to&&r.why));
});
test('every kind of saved plan can be compared',()=>{
 for(const patch of [{currentAge:70,retireAge:60,spouseCurrentAge:68},{housingMode:'jeonse',deposit:20000},{housingMode:'monthly_rent',deposit:1000,monthlyRent:60},{spouseEnabled:false,selfLifeExpectancy:72},{downsizeEnabled:true}]){
  const c=comparePlan(normalizeInput(saved(patch)),{runs:20});
  assert.ok(Number.isInteger(c.before.successRate)&&Number.isInteger(c.after.successRate));
 }
});
test('a backup made by an older model is reported, one made by this version is not',()=>{
 const text=serializeBackup([{id:'a',name:'계획',input:normalizeInput(KR_DEFAULTS)}],'a');
 assert.equal(parseBackup(text).olderModel,false);
 assert.equal(parseBackup(text.replace(ASSUMPTIONS.version,'kr-v6-2026-10')).olderModel,true);
 const old=JSON.stringify({format:'retirement-simulator',version:1,scenarios:[{id:'a',name:'예전',input:saved({})}]});
 assert.equal(parseBackup(old).olderModel,true);
});
test('the frozen model is reachable only through the upgrade worker',()=>{
 const src=file=>readFileSync(new URL(`../../src/${file}`,import.meta.url),'utf8');
 assert.doesNotMatch(src('App.jsx'),/archive\/v6|comparePlan/);
 assert.doesNotMatch(src('features/upgrade/UpgradeNotice.jsx'),/archive\/v6|comparePlan\.js/);
});
