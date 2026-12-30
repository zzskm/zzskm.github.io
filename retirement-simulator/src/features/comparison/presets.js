import { isAlreadyRetired } from "../../model/effectiveInput.js";
// 한 번에 여러 개 비교. generate가 바꿀 값을 돌려주고, 이름은 state/planName.js가 그 값으로 짓는다
const EXPLORE_PRESETS = [
  {
    id: "retire-age", label: "퇴직 나이 비교",
    description: "3년 앞당기거나 3년, 5년 늦추면?",
    workingOnly: true,
    // 이미 지난 나이로 앞당기는 비교는 만들지 않는다
    generate: (base) => [Math.max(40, base.retireAge - 3), Math.min(75, base.retireAge + 3), Math.min(75, base.retireAge + 5)]
      .filter(retireAge => retireAge > base.currentAge)
      .map(retireAge => ({ patch: { retireAge } }))
  },
  {
    id: "living-cost", label: "노후 생활비 비교",
    description: "퇴직 후 한 달에 50만원 덜 쓰거나 더 쓰면?",
    generate: (base) => [-50, 50].map(n => ({ patch: {
      bridgeLivingCost: Math.max(50, base.bridgeLivingCost + n),
      retirementLivingCost: Math.max(50, base.retirementLivingCost + n) } }))
  },
  {
    id: "savings", label: "지금 생활비 비교",
    description: "지금부터 한 달에 30만원, 60만원씩 덜 쓰고 모으면?",
    workingOnly: true,
    generate: (base) => [30, 60].map(n => ({ patch: { workingLivingCost: Math.max(50, (base.workingLivingCost ?? 300) - n) } }))
  },
  {
    id: "stress", label: "시장 충격 비교",
    description: "퇴직 직후 시장이 나빠지면?", whenRetired: "지금부터 시장이 나빠지면?",
    generate: () => ["mild", "severe", "2008"].map(stressTest => ({ patch: { stressTest, projectionStress: true } }))
  },
];

// 이미 은퇴했으면 퇴직 시점과 일하는 동안의 저축은 비교할 것이 없고, 시장 충격은 지금부터 온다고 본다
const availableExplorePresets = (input) => !isAlreadyRetired(input) ? EXPLORE_PRESETS
  : EXPLORE_PRESETS.filter(p => !p.workingOnly).map(p => p.whenRetired ? { ...p, description: p.whenRetired } : p);

export { EXPLORE_PRESETS, availableExplorePresets };
