import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { runScenarioBand } from '../../src/model/scenarios.js';
import { EXPLORE_PRESETS, availableExplorePresets } from '../../src/features/comparison/presets.js';

test('the shock starts at retirement, or now for people who have retired, and the menu says which',()=>{
 const shock=patch=>availableExplorePresets(normalizeInput({...KR_DEFAULTS,...patch})).find(p=>p.id==='stress').description;
 assert.equal(shock({}),'퇴직 직후 시장이 나빠지면?');assert.equal(shock({currentAge:70,retireAge:60}),'지금부터 시장이 나빠지면?');
});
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
