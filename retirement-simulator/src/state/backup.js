import { ASSUMPTIONS } from '../model/assumptions.js';
import { KR_DEFAULTS, UI_RANGES, SCENARIO_COLORS } from '../model/defaults.js';
import { normalizeInput } from './migration.js';
import { rollForwardAges } from './planYear.js';
import { validateInput } from '../model/validation.js';
import { FIELD_NAMES } from './fieldNames.js';
export const BACKUP_FORMAT = 'retirement-simulator';
export const MAX_BACKUP_BYTES = 2_000_000;
// 화면에 그대로 보여 줄 수 있는 오류
export class BackupError extends Error {}
export function checkBackupSize(bytes) {
  if (bytes > MAX_BACKUP_BYTES) throw new BackupError('백업 파일은 2MB 이하여야 합니다.');
}
const checkSize = text => checkBackupSize(new TextEncoder().encode(text).byteLength);
export function serializeBackup(scenarios, activeId) {
  const text = JSON.stringify({format:BACKUP_FORMAT,version:1,assumptionVersion:ASSUMPTIONS.version,exportedAt:new Date().toISOString(),activeId,scenarios},null,2);
  checkSize(text);
  return text;
}
// unfinished: 계획 수명이 퇴직 나이보다 적은 것처럼 계산할 수 없는 계획도 받는다. 시뮬레이터는 고칠 칸을 알려 주므로
// 내보낸 계획을 그대로 돌려받아야 한다. 계산부터 하는 다른 앱은 받지 않는다
export function parseBackup(text, year, options) {
  checkSize(text);
  try { return readBackup(text, year, options); }
  catch (error) { throw error instanceof BackupError ? error : new BackupError('백업 파일이 아니거나 깨진 파일입니다.', { cause: error }); }
}
function readBackup(text, year, { unfinished = false } = {}) {
  const obj=JSON.parse(text);
  if (!obj || typeof obj !== 'object' || (obj.format && obj.format!==BACKUP_FORMAT) || (obj.version && obj.version!==1)) throw new BackupError('은퇴 시뮬레이터에서 읽을 수 있는 백업 파일이 아닙니다.');
  if (!Array.isArray(obj.scenarios) || !obj.scenarios.length) throw new BackupError('백업 파일에 계획이 없습니다.');
  const ids=new Set();
  let agesUpdated=false;
  const scenarios=obj.scenarios.map((s,idx)=>{
    const name=String(s?.name||`계획 ${idx+1}`).slice(0,80);
    const wrong=(key,problem)=>new BackupError(`‘${name}’에 있는 ‘${FIELD_NAMES[key]??'이름을 알 수 없는'}’ 값${problem}`);
    if (!s || typeof s.input!=='object' || !s.input || Array.isArray(s.input)) throw new BackupError(`‘${name}’에 입력값이 없습니다.`);
    if (Array.isArray(s.input.children) && s.input.children.length>5) throw new BackupError(`‘${name}’의 자녀가 5명을 넘습니다.`);
    if ('projectionStress' in s.input && typeof s.input.projectionStress !== 'boolean') throw new BackupError(`‘${name}’에 시장 충격을 반영할지 정해져 있지 않습니다.`);
    const rolled=rollForwardAges(s.input,year);
    if(rolled.years>0) agesUpdated=true;
    // Check the plan as it was saved: growing older since then must not make a backup unreadable.
    const input=normalizeInput(s.input);
    for(const [key,def] of Object.entries(KR_DEFAULTS)) {
      if(typeof def==='number' && (typeof input[key]!=='number'||!Number.isFinite(input[key]))) throw wrong(key,'이 숫자가 아닙니다.');
      if(typeof def==='boolean' && typeof input[key]!=='boolean') throw wrong(key,'을 읽을 수 없습니다.');
    }
    for(const [key,range] of Object.entries(UI_RANGES)) {
      if(key==='postRetireWorkUntilAge') {
        if(input[key]===null) continue;   // 정하지 않은 계획
        if(!Number.isInteger(input[key])) throw wrong(key,'이 정수가 아닙니다.');
      }
      const v=input[key], hi=Math.max(range.max,range.typedMax??range.max), lo=['workingLivingCost','bridgeLivingCost','retirementLivingCost'].includes(key)?0:range.min;
      // Accept existing ages and zero living costs from legacy versions, but bound imported work.
      if(v<lo||v>hi) throw wrong(key,`(${v.toLocaleString()})이 범위(${lo.toLocaleString()}~${hi.toLocaleString()}${range.unit})를 벗어났습니다.`);
    }
    const enums={housingMode:['own','jeonse','monthly_rent'],stressTest:['none','mild','severe','2008'],selfNpInputMode:['auto','manual'],spouseNpInputMode:['auto','manual'],selfSalaryBasis:['gross','net'],spouseSalaryBasis:['gross','net']};
    for(const [k,values] of Object.entries(enums)) if(!values.includes(input[k])) throw wrong(k,'을 읽을 수 없습니다.');
    if(!unfinished) {
      if(input.selfLifeExpectancy<=input.currentAge || (input.spouseEnabled && input.spouseLifeExpectancy<=input.spouseCurrentAge)) throw new BackupError(`‘${name}’의 계획 수명이 현재 나이보다 많지 않습니다.`);
      const invalid=validateInput(input).find(w=>w.level==='error');
      if(invalid) throw new BackupError(`‘${name}’의 ${invalid.msg}`);
    }
    if(input.children.some(c=>!Number.isInteger(c.birthYear)||c.birthYear<1900||c.birthYear>2100)) throw new BackupError(`‘${name}’에 있는 자녀 출생연도를 읽을 수 없습니다.`);
    const id=typeof s.id==='string'&&s.id&&!ids.has(s.id)?s.id:`import-${idx}`;ids.add(id);
    return {...s,id,name,color:SCENARIO_COLORS[idx%SCENARIO_COLORS.length],input:normalizeInput(rolled.input)};
  });
  return {scenarios,agesUpdated,olderModel:obj.assumptionVersion!==ASSUMPTIONS.version,activeId:scenarios.some(s=>s.id===obj.activeId)?obj.activeId:scenarios[0].id};
}
