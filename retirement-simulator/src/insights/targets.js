import { calculateScenario } from '../model/cashflow.js';
import { runScenarioBand } from '../model/scenarios.js';
import { normalizeInput } from '../state/migration.js';
import { isAlreadyRetired, retirementStartAge } from '../model/effectiveInput.js';
const holds=r=>r.depletionAge===null;

// What investment balance must be available AT retirement for the deterministic
// 100% readiness threshold? Not a 100% Monte Carlo success probability.
// Bounded bisection in whole 만원, verified with the actual projection.
export function retirementReadinessInvestmentTarget(input, base = calculateScenario(input)) {
 if (holds(base)) return {additionalAtRetirement:0,targetAtRetirement:base.totalAssetsAtRetirement,readinessBefore:base.readinessRatio};
 // Extra money at retirement cannot close a gap that happens earlier.
 if (base.depletionAge<retirementStartAge(input)) return {additionalAtRetirement:null,targetAtRetirement:null,readinessBefore:base.readinessRatio,shortBeforeRetirement:true};
 const meets=amount=>holds(calculateScenario(input,undefined,undefined,{retirementTopUp:amount}));
 const maxTopUp=1000000; // 100억원 bound, avoid pretending arbitrarily large targets are feasible
 let hi=1000;
 while(hi<maxTopUp&&!meets(hi)) hi=Math.min(maxTopUp,hi*2);
 if(!meets(hi))return {additionalAtRetirement:null,targetAtRetirement:null,readinessBefore:base.readinessRatio};
 let lo=0;
 while(hi-lo>1){
  const mid=Math.floor((lo+hi)/2);
  if(meets(mid))hi=mid;else lo=mid;
 }
 if(!meets(hi))return {additionalAtRetirement:null,targetAtRetirement:null,readinessBefore:base.readinessRatio};
 return {additionalAtRetirement:hi,targetAtRetirement:Math.round(base.totalAssetsAtRetirement+hi),readinessBefore:base.readinessRatio};
}
export function exploreTargets(input) {
 const calculate=patch=>calculateScenario(normalizeInput({...input,...patch}));
 const base=calculate({});
 const readinessInvestmentTarget=retirementReadinessInvestmentTarget(input,base);
 // Discrete searches deliberately report ranges rather than a guaranteed optimum.
 const ages=Array.from({length:Math.max(0,76-Math.max(input.currentAge+1,25))},(_,n)=>Math.max(input.currentAge+1,25)+n).filter(n=>n<input.selfLifeExpectancy);
 const alreadyRetired=isAlreadyRetired(input);
 const earliest=alreadyRetired?null:ages.find(age=>holds(calculate({retireAge:age})))??null;
 const assetSteps=[0,1000,2500,5000,10000,20000,40000,80000,160000,320000,640000].filter(n=>input.savingsBalance+n<=1000000);
 const additionalAssets=assetSteps.find(n=>holds(calculate({savingsBalance:input.savingsBalance+n})))??null;
 const maxSaving=Math.max(0,input.workingLivingCost-50);
 const savingSteps=[...new Set([0,10,25,50,75,100,150,200,300,Math.round(maxSaving)].filter(n=>n<=maxSaving))].sort((a,b)=>a-b);
 const monthlySaving=!alreadyRetired?savingSteps.find(n=>holds(calculate({workingLivingCost:input.workingLivingCost-n})))??null:null;
 const costs=[...new Set([50,...Array.from({length:19},(_,n)=>Math.round(input.retirementLivingCost*(.1+(n*.1)))).filter(n=>n>=50&&n<=3000)])].sort((a,b)=>a-b);
 const spending=costs.filter(n=>holds(calculate({retirementLivingCost:n}))).at(-1)??null;
 const longevityPatch={selfLifeExpectancy:Math.min(105,input.selfLifeExpectancy+5),...(input.spouseEnabled?{spouseLifeExpectancy:Math.min(105,input.spouseLifeExpectancy+5)}:{})};
 const longevity=calculate(longevityPatch);
 const shockPatch={stressTest:'severe',projectionStress:true};
 const shock=runScenarioBand(normalizeInput({...input,...shockPatch})).sequenceShock;
 return {alreadyRetired,earliest,additionalAssets,monthlySaving,spending,baseEndAge:base.simEndAge,readinessInvestmentTarget,
  longevity:{patch:longevityPatch,depletionAge:longevity.depletionAge,endAge:longevity.simEndAge,final:longevity.yearlyAssetFlow.at(-1)?.financialAssets??0},
  shock:{patch:shockPatch,depletionAge:shock.depletionAge,readinessRatio:shock.readinessRatio},
  patches:{retirement:earliest===null?null:{retireAge:earliest},assets:additionalAssets===null?null:{savingsBalance:input.savingsBalance+additionalAssets},saving:monthlySaving===null?null:{workingLivingCost:input.workingLivingCost-monthlySaving},spending:spending===null?null:{retirementLivingCost:spending}},
 };
}
