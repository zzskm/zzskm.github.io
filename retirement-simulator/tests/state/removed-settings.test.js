import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { calculateScenario } from '../../src/model/cashflow.js';
import { parseBackup, serializeBackup } from '../../src/state/backup.js';
import * as v6 from '../../src/model/archive/v6.js';

// Settings that v7 removed stay in older plans and backups. They must open, change nothing and stay readable by older screens.
const REMOVED={withdrawalStrategy:['bucket','4pct','vpw','unified','whatever'],housingInflationScenario:['stable','realistic','stress']};
for(const [key,values] of Object.entries(REMOVED)){
 test(`a stored ${key} opens and no longer changes the result`,()=>{
  assert.equal(key in KR_DEFAULTS,false);
  const plain=normalizeInput(KR_DEFAULTS),expected=calculateScenario(plain);
  for(const value of values){
   const old=normalizeInput({...KR_DEFAULTS,[key]:value});
   assert.deepEqual(calculateScenario(old),expected,value);
   const [restored]=parseBackup(serializeBackup([{id:'s',name:'예전',input:old}],'s')).scenarios;
   assert.deepEqual(restored.input,old);
  }
 });
}
test('plans written by this version still calculate in the published v6 screens',()=>{
 const saved=JSON.parse(JSON.stringify(normalizeInput(KR_DEFAULTS))),read=v6.normalizeInput(saved);
 assert.equal(read.withdrawalStrategy,'bucket');
 assert.ok(v6.calculateScenario(read).yearlyAssetFlow.every(y=>Object.values(y).every(v=>typeof v!=='number'||Number.isFinite(v))));
});
