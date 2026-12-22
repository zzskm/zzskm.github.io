import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { chartPhases } from '../../src/features/results/chartPhases.js';
const phases=patch=>{const input=normalizeInput({...KR_DEFAULTS,...patch}),r=calculateScenario(input);return {end:r.simEndAge,areas:chartPhases(input,r.simEndAge).map(p=>[p.phase,p.x1,p.x2])};};

test('the pension background reaches the end of the chart when the spouse lives longer',()=>{
 const {end,areas}=phases({selfLifeExpectancy:85,spouseLifeExpectancy:95});
 assert.equal(end,97);
 assert.deepEqual(areas,[['work',40,60],['bridge',60,65],['pension',65,97]]);
});
test('phases that are over or never happen are left out',()=>{
 assert.deepEqual(phases({currentAge:62,retireAge:58,spouseEnabled:false}).areas,[['bridge',62,65],['pension',65,90]]);
 assert.deepEqual(phases({currentAge:70,retireAge:58,spouseEnabled:false}).areas,[['pension',70,90]]);
 assert.deepEqual(phases({retireAge:68,spouseEnabled:false}).areas,[['work',40,68],['pension',68,90]]);
});
