import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BackupError, serializeBackup, parseBackup } from '../../src/state/backup.js';
import { FIELD_NAMES } from '../../src/state/fieldNames.js';
import { loadInitial, saveScenarios, LS_KEY } from '../../src/state/scenarioStore.js';
import { KR_DEFAULTS, UI_RANGES } from '../../src/model/defaults.js';
import { normalizeInput } from '../../src/state/migration.js';
import { parseNumericDraft } from '../../src/utils/units.js';
function storage(data={}) { return {data,getItem:k=>data[k]??null,setItem:(k,v)=>{data[k]=v;}}; }
const base={id:'base',name:'원본',input:normalizeInput(KR_DEFAULTS)};
test('backup round trip preserves all scenarios and salary basis',()=>{
 const r=parseBackup(serializeBackup([base],'base')); assert.deepEqual(r.scenarios[0].input,base.input);assert.equal(r.activeId,'base');
});
test('reject malformed imports before any state mutation',()=>{
 for(const text of ['null','{}','[]','{"version":99,"scenarios":[]}',JSON.stringify({scenarios:[{...base,input:{...base.input,investmentBalance:'1000'}}]}),JSON.stringify({scenarios:[{...base,input:{...base.input,currentAge:100000}}]})]) assert.throws(()=>parseBackup(text));
});
test('all supported storage versions and migration fields survive',()=>{
 for(const key of ['retirement-sim-v5','retirement-sim-v4','retirement-sim-v3-stepwise','retirement-sim-v2']) {
  const raw={currentSalary:3600,retirementBalance:2000,privatePensionBalance:1000,cashSavings:500,spouseMonthlyIncome:100,child1BirthYear:2018,hasHouse:false,withdrawalStrategy:'unified'};
  const st=storage({[key]:JSON.stringify({scenarios:[{id:'s',name:'내 계획',input:raw}],activeId:'s'})});
  const loaded=loadInitial(st);const input=loaded.scenarios[0].input;
  assert.equal(input.investmentBalance,3000);assert.equal(input.savingsBalance,500);assert.equal(input.selfCurrentSalary,3600);assert.equal(input.spouseCurrentSalary,1200);assert.equal(input.children[0].birthYear,2018);assert.equal(input.housingMode,'monthly_rent');
  assert.ok(saveScenarios(loaded.scenarios,loaded.activeId,st));assert.deepEqual(loadInitial(st).scenarios,loaded.scenarios);
 }
});
test('corrupt current key does not hide valid legacy data or get silently overwritten',()=>{
 const st=storage({[LS_KEY]:'broken','retirement-sim-v4':JSON.stringify({scenarios:[base],activeId:'missing'})});
 const loaded=loadInitial(st);assert.equal(loaded.storageError,true);assert.equal(loaded.activeId,'base');assert.equal(st.data[LS_KEY],'broken');
});
test('exact previous payload is backed up, write failures are reported',()=>{
 const raw=JSON.stringify({scenarios:[base],activeId:'base'});const st=storage({[LS_KEY]:raw});
 assert.ok(saveScenarios([base],'base',st));assert.equal(st.data['retirement-sim-recovery-v5'],raw);
 assert.equal(saveScenarios([base],'base',{getItem(){throw Error('denied');}}),false);
});
test('numeric drafts accept precision and units, reject empty/nonfinite/out of bounds',()=>{
 assert.equal(parseNumericDraft('1,234.56',{min:0,max:2000}).value,1234.56);
 assert.equal(parseNumericDraft('.5',{min:0,max:10000,scale:10000}).value,5000);
 for(const s of ['', '.', 'Infinity','1e999','-1']) assert.equal(parseNumericDraft(s,{min:0,max:100}).valid,false);
 assert.equal(parseNumericDraft('40.5',{min:20,max:70,integer:true}).valid,false);
 assert.equal(parseNumericDraft('1234',{min:0,max:50000}).value,1234);
});
test('complete backups with over twelve scenarios round trip without data loss',()=>{
 const scenarios=Array.from({length:13},(_,n)=>({...base,id:`s${n}`,name:`계획 ${n}`,input:{...base.input,retireAge:60+n%5}})),restored=parseBackup(serializeBackup(scenarios,'s12'));
 assert.equal(restored.scenarios.length,13);assert.equal(restored.activeId,'s12');assert.deepEqual(restored.scenarios.map(s=>s.input),scenarios.map(s=>s.input));
});
test('export and import share the same UTF-8 byte limit',()=>{
 const scenarios=[{...base,name:'가'.repeat(700000)}];assert.throws(()=>serializeBackup(scenarios,'base'),/2MB/);assert.throws(()=>parseBackup(JSON.stringify({scenarios})),/2MB/);
 assert.throws(()=>parseBackup(JSON.stringify({scenarios:[{...base,input:{...base.input,projectionStress:'true'}}]})),/시장 충격/);
});
test('a backup that cannot be read says why in Korean and names the plan and the field',()=>{
 const why=text=>{try{parseBackup(text);}catch(error){assert.ok(error instanceof BackupError);return error.message;}assert.fail('accepted');};
 const plan=patch=>JSON.stringify({scenarios:[{...base,input:{...base.input,...patch}}]});
 const broken='백업 파일이 아니거나 깨진 파일입니다.';
 for(const text of ['','hello','{"scenarios":[','{"scenarios":[{"input":{"children":[null],"_sources":3}}'])assert.equal(why(text),broken);
 assert.equal(why('{}'),'백업 파일에 계획이 없습니다.');
 for(const text of ['null','3','{"format":"other","scenarios":[]}','{"version":99,"scenarios":[]}'])assert.equal(why(text),'은퇴 시뮬레이터에서 읽을 수 있는 백업 파일이 아닙니다.');
 assert.equal(why(plan({currentAge:100000})),'‘원본’에 있는 ‘현재 나이’ 값(100,000)이 범위(25~100세)를 벗어났습니다.');
 assert.equal(why(plan({investmentBalance:'1000'})),'‘원본’에 있는 ‘투자·퇴직연금’ 값이 숫자가 아닙니다.');
 const all=[...Object.keys(UI_RANGES).flatMap(k=>[why(plan({[k]:-1e9})),why(plan({[k]:'x'}))]),...Object.keys(KR_DEFAULTS).filter(k=>typeof KR_DEFAULTS[k]==='boolean').map(k=>why(plan({[k]:'x'}))),
  ...['housingMode','stressTest','selfNpInputMode','selfSalaryBasis'].map(k=>why(plan({[k]:'x'}))),why(plan({children:[{birthYear:3}]})),why(plan({selfLifeExpectancy:70,retireAge:75}))];
 assert.deepEqual(all.filter(m=>/[A-Za-z]{2}|이름을 알 수 없는|undefined/.test(m)),[]);
});
test('names of fields in messages are the names on the screen',()=>{
 const screen=['features/inputs/InputPanel.jsx','features/inputs/CoreFields.jsx','components/HomePlanFields.jsx','components/LaterLifeFields.jsx'].map(f=>readFileSync(new URL('../../src/'+f,import.meta.url),'utf8')).join();
 for(const [key,def] of Object.entries(KR_DEFAULTS))if(typeof def!=='object'||key in UI_RANGES)if(key!=='mortgagePriority')assert.ok(FIELD_NAMES[key],key);
 // The screen puts '본인', '배우자' and the age together with the rest of the label.
 const shown=name=>[name,name.replace(/^(본인|배우자) /,''),name.replace(/^75세부터 /,'')].some(n=>screen.includes(n));
 for(const [key,name] of Object.entries(FIELD_NAMES))if(!['asOfYear','balanceMonth'].includes(key))assert.ok(shown(name)||/^(본인|배우자) (소득|국민연금|예상 국민연금)$/.test(name),name);
});
test('the simulator gets back every plan it exports, even one it cannot calculate yet',()=>{
 for(const patch of [{retireAge:75,selfLifeExpectancy:70},{currentAge:95,selfLifeExpectancy:90},{spouseEnabled:true,spouseCurrentAge:92,spouseLifeExpectancy:90}]){
  const text=serializeBackup([base,{...base,id:'b',input:{...base.input,...patch}}],'b');
  assert.throws(()=>parseBackup(text),/계획 수명/);   // another app that starts calculating at once must not get it
  assert.deepEqual(parseBackup(text,undefined,{unfinished:true}).scenarios[1].input,{...base.input,...patch});
 }
});
