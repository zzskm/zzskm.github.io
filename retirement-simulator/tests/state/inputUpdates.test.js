import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { applyInputPatch, lifespanPatch } from '../../src/state/inputUpdates.js';
import { cannotCalculate } from '../../src/insights/inputProblems.js';
import { SECTION_FIELDS } from '../../src/state/sections.js';
test('field and section resets clear provenance and retain unrelated settings',()=>{
 const initial=normalizeInput({...KR_DEFAULTS,retireAge:62,savingsBalance:1234,investmentBalance:9000,_sources:{retireAge:'user',savingsBalance:'user',investmentBalance:'user',_sources:'user'}}),original=JSON.stringify(initial);
 const one=applyInputPatch(initial,{retireAge:KR_DEFAULTS.retireAge},{source:'default'});
 assert.equal(one.retireAge,KR_DEFAULTS.retireAge);assert.equal(one._sources.retireAge,undefined);assert.equal(one._sources.savingsBalance,'user');assert.equal(one.savingsBalance,1234);
 const patch=Object.fromEntries(SECTION_FIELDS['가진 돈'].map(k=>[k,KR_DEFAULTS[k]])),section=applyInputPatch(initial,patch,{source:'default'});
 assert.equal(section.savingsBalance,KR_DEFAULTS.savingsBalance);assert.equal(section.investmentBalance,KR_DEFAULTS.investmentBalance);
 for(const k of SECTION_FIELDS['가진 돈'])assert.equal(section._sources[k],undefined);
 assert.equal(section.retireAge,62);assert.equal(section._sources.retireAge,'user');assert.equal(section._sources._sources,undefined);assert.equal(JSON.stringify(initial),original);
 assert.equal(applyInputPatch(one,{retireAge:63})._sources.retireAge,'user');
});
test('a quick lifespan changes both people, but nobody who is already that old',()=>{
 const plan=patch=>normalizeInput({...KR_DEFAULTS,...patch}),older=plan({currentAge:80,retireAge:60,selfLifeExpectancy:87,spouseCurrentAge:91,spouseLifeExpectancy:95});
 assert.deepEqual(lifespanPatch(plan({}),90),{selfLifeExpectancy:90,spouseLifeExpectancy:90});assert.deepEqual(lifespanPatch(plan({spouseEnabled:false}),85),{selfLifeExpectancy:85});
 assert.deepEqual(lifespanPatch(older,90),{selfLifeExpectancy:90});assert.deepEqual(lifespanPatch(plan({currentAge:86,retireAge:60}),85),{spouseLifeExpectancy:85});
 for(const age of [85,90,95])assert.equal(cannotCalculate(applyInputPatch(older,lifespanPatch(older,age))),false);   // the result gave way to an error about a value nobody typed
 // Checking a longer life makes no life shorter.
 const input=plan({selfLifeExpectancy:85,spouseLifeExpectancy:95});assert.deepEqual(lifespanPatch(input,90,{extend:true}),{selfLifeExpectancy:90,spouseLifeExpectancy:95});
});
test('every setting belongs to exactly one input section, so section resets miss nothing',()=>{
 const listed=Object.values(SECTION_FIELDS).flat();
 assert.equal(new Set(listed).size,listed.length);
 assert.deepEqual(Object.keys(KR_DEFAULTS).filter(k=>!['asOfYear','balanceMonth'].includes(k)&&!listed.includes(k)),[]);
 assert.deepEqual(listed.filter(k=>k!=='projectionStress'&&!(k in KR_DEFAULTS)),[]);
});
test('the input screen shows each setting in the section that resets it',()=>{
 const read=file=>readFileSync(new URL(`../../src/${file}`,import.meta.url),'utf8');
 const panel=read('features/inputs/InputPanel.jsx'),core=read('features/inputs/CoreFields.jsx');
 const seen=new Set();
 for(const [title,fields] of Object.entries(SECTION_FIELDS)){
  const start=panel.indexOf(`<Section title="${title}"`);assert.ok(start>=0,title);
  const next=panel.indexOf('<Section title=',start+1),body=panel.slice(start,next<0?panel.indexOf('function PensionTiming'):next);
  const shared=[...body.matchAll(/<(\w+Fields) \{\.\.\.f\} \/>/g)].map(([,name])=>core.split(`export function ${name}(`)[1]?.split('\nexport function ')[0]??'').join('');
  for(const [,key] of (body+shared).matchAll(/(?:<Num k|onChange\()"?=?"(\w+)"/g)){seen.add(key);assert.ok(fields.includes(key),`${key} in ${title}`);}
 }
 assert.ok(seen.size>=30,`only ${seen.size} settings found`);
});
