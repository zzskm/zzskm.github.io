import { retirementStartAge } from '../../model/effectiveInput.js';

// Background areas of the asset chart, up to the last charted age. The chart runs until the
// later death of a couple, so endAge must be the result's simEndAge, not the planner's lifespan.
export function chartPhases(input, endAge) {
  const start = input.currentAge, retire = retirementStartAge(input), pension = Math.max(retire, input.selfPensionStartAge);
  return [
    { phase: 'work', x1: start, x2: retire, fill: '#10b981', opacity: 0.05 },
    { phase: 'bridge', x1: retire, x2: pension, fill: '#ef4444', opacity: 0.07 },
    { phase: 'pension', x1: pension, x2: endAge, fill: '#3b82f6', opacity: 0.05 },
  ].map(p => ({ ...p, x2: Math.min(p.x2, endAge) })).filter(p => p.x2 > p.x1);
}
