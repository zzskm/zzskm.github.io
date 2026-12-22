import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
const plan=patch=>normalizeInput({...KR_DEFAULTS,children:[],spouseCurrentAge:40,...patch});
const living=(input,age)=>calculateScenario(input).yearlyAssetFlow.find(y=>y.age===age).livingMonthly;

test('living costs shrink alike whichever spouse is left',()=>{
 const both=living(plan({}),80);
 const selfLeft=living(plan({spouseLifeExpectancy:75}),80),spouseLeft=living(plan({selfLifeExpectancy:75}),80);
 assert.equal(both,110);assert.equal(selfLeft,77);assert.equal(spouseLeft,77);
 assert.equal(living(plan({spouseLifeExpectancy:75}),75),110);
 assert.equal(living(plan({spouseLifeExpectancy:75}),76),77);
});
test('a household that starts with one person is not reduced',()=>{
 assert.equal(living(plan({spouseEnabled:false}),80),110);
});
