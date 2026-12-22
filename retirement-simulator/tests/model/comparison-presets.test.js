import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { runScenarioBand } from '../../src/model/scenarios.js';
import { EXPLORE_PRESETS } from '../../src/features/comparison/presets.js';

test('stress comparison plans apply their shock to the primary result',()=>{
 const base=normalizeInput(KR_DEFAULTS),baseline=runScenarioBand(base).mid;
 const plans=EXPLORE_PRESETS.find(p=>p.id==='stress').generate(base).map(g=>normalizeInput({...base,...g.patch}));
 assert.deepEqual(plans.map(p=>p.stressTest),['mild','severe','2008']);
 const finals=new Set([baseline.assetBucketsAtEnd.totalFinancial]);
 for(const plan of plans){
  const band=runScenarioBand(plan);
  assert.equal(plan.projectionStress,true);
  assert.deepEqual(band.mid,band.sequenceShock);
  assert.ok(band.mid.readinessRatio<baseline.readinessRatio);
  finals.add(band.mid.assetBucketsAtEnd.totalFinancial);
 }
 assert.equal(finals.size,4);
});
