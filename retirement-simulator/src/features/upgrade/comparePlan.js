import * as v6 from '../../model/archive/v6.js';
import { ASSUMPTIONS } from '../../model/assumptions.js';
import { calculateScenario } from '../../model/cashflow.js';
import { runMonteCarlo } from '../../model/monteCarlo.js';
import { severanceMode, isAlreadyRetired } from '../../model/effectiveInput.js';

// Loaded only by the upgrade worker, so the frozen model never reaches people who start a new plan.
const LATE=75;
const outcome=(result,mc)=>({depletionAge:result.depletionAge,simEndAge:result.simEndAge,successRate:mc.successRate});
const average=(result,pick)=>{
 const rows=result.yearlyAssetFlow.filter(y=>y.age>=LATE);
 return rows.length?Math.round(rows.reduce((sum,y)=>sum+pick(y),0)/rows.length):null;
};
export function comparePlan(input,{runs}={}) {
 const oldInput=v6.normalizeInput(input),options=runs?{runs}:{};
 const before=v6.calculateScenario(oldInput),after=calculateScenario(input);
 const reasons=[];
 const changed=(label,from,to,why)=>{if(from!==null&&to!==null&&Math.abs(from-to)>=1)reasons.push({label,from,to,why});};
 const late=(label,pick,why)=>changed(label,average(before,pick),average(after,pick),why);
 late('75세 이후 평균 월 생활비',y=>y.livingMonthly,'65세와 75세에 자동으로 깎던 계산을 없애고, 입력한 금액에서 정해 둔 비율만 줄입니다.');
 late('75세 이후 평균 월 의료비',y=>y.medicalMonthly-(y.careMonthly??0),'건강보험 통계의 평균 본인부담으로 낮췄습니다.');
 late('75세 이후 평균 월 간병비',y=>y.careMonthly??0,'생애 마지막 간병비를 의료비에서 떼어 따로 계산합니다.');
 late('75세 이후 평균 월 주거비',y=>y.maintMonthlyOut+y.rentMonthlyOut,'관리비·월세·보증금이 지나치게 빨리 오르던 것을 고쳤습니다.');
 changed('본인 국민연금 (월)',before.selfNpMonthly,after.selfNpMonthly,'가입기간을 60세 전까지만 셉니다.');
 changed('배우자 국민연금 (월)',before.spouseNpMonthly,after.spouseNpMonthly,'가입기간을 60세 전까지만 셉니다.');
 if(!isAlreadyRetired(input)) {
  const work=result=>{const rows=result.yearlyAssetFlow.filter(y=>y.phase==='work');return Math.round(rows.reduce((sum,y)=>sum+y.selfSalaryMonthly+y.spouseSalaryMonthly,0)/rows.length);};
  changed('퇴직 전 평균 월 실수령액',work(before),work(after),'2033년까지 오르는 국민연금 보험료를 뺍니다.');
  if(severanceMode(input)==='lump')changed('퇴직 시 금융자산',before.totalAssetsAtRetirement,after.totalAssetsAtRetirement,'퇴직금을 25세부터가 아니라 지금 직장 근속연수로 계산합니다.');
 }
 return {from:v6.ASSUMPTIONS.version,to:ASSUMPTIONS.version,
  before:outcome(before,v6.runMonteCarlo(oldInput,undefined,options)),after:outcome(after,runMonteCarlo(input,undefined,options)),reasons};
}
