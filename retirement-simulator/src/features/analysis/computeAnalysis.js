import { runMonteCarlo } from '../../model/monteCarlo.js';
import { findInsights } from '../../insights/recommendations.js';
import { exploreTargets } from '../../insights/targets.js';
// onRate gets the success rate as soon as it is known; the suggestions take several times longer.
export function computeAnalysis(input,onRate) {
 const start=performance.now();
 const mc=runMonteCarlo(input);
 onRate?.(mc);
 const insights=findInsights(input,mc.successRate);
 const targets=exploreTargets(input);
 return {mc,insights,targets,durationMs:Math.round(performance.now()-start)};
}
