import { buildStressRateFn } from "./stress.js";
import { ASSUMPTIONS } from "./assumptions.js";

import { calculateScenario } from "./cashflow.js";

const STRESS_PRESETS = {
  none:   { label: "없음",              color: "none" },
  mild:   { label: "경미 (−5%p, 3년)", color: "#f59e0b",
            desc: "퇴직 직후 3년 동안 수익률이 5%p 낮습니다. 2001년 닷컴 버블 붕괴와 비슷합니다." },
  severe: { label: "중간 (−10%p, 5년)", color: "#ef4444",
            desc: "퇴직 직후 5년 동안 수익률이 10%p 낮습니다. 2008년 금융위기 뒤의 긴 침체와 비슷합니다." },
  "2008": { label: "2008 (−30%, 회복)", color: "#7c3aed",
            desc: "첫해에 수익률이 30%p 낮고, 다음 2년은 10%p 높고, 그 뒤에는 평소와 같습니다." },
};

// 수익률 밴드 (명목 % 기준)
function runScenarioBand(input, assumptions = ASSUMPTIONS, opts = {}) {
  const r = input.investmentReturnRate;
  const s = input.scenarioBandSpread;

  // C1: 선택된 stressTest 프리셋으로 sequenceShock 계산
  const stressKey = input.stressTest ?? "severe";
  const hasStress = stressKey !== "none";

  return {
    pessimistic:    calculateScenario(input, r - s, assumptions, opts),
    mid:            calculateScenario(input, r,     assumptions, opts),
    optimistic:     calculateScenario(input, r + s, assumptions, opts),
    sequenceShock:  hasStress
      ? calculateScenario({ ...input, stressTest: stressKey, projectionStress: true }, undefined, assumptions, opts)
      : null,
    stressKey,  // UI에서 라벨 표시용
  };
}


export { STRESS_PRESETS, buildStressRateFn, runScenarioBand };
