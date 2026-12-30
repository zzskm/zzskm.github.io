import { isAlreadyRetired } from "../../model/effectiveInput.js";
// 한 번에 여러 개 비교. generate가 바꿀 값을 돌려주고, 이름은 state/planName.js가 그 값으로 짓는다
const EXPLORE_PRESETS = [
  {
    id: "retire-age", label: "은퇴 시점 비교",
    description: "은퇴 나이를 ±3·5년 변경하면 어떻게 될까?",
    workingOnly: true,
    // 이미 지난 나이로 앞당기는 비교는 만들지 않는다
    generate: (base) => [Math.max(40, base.retireAge - 3), Math.min(75, base.retireAge + 3), Math.min(75, base.retireAge + 5)]
      .filter(retireAge => retireAge > base.currentAge)
      .map(retireAge => ({ patch: { retireAge } }))
  },
  {
    id: "living-cost", label: "생활비 비교",
    description: "월 ±50만원이면 결과가 얼마나 달라질까?",
    generate: (base) => [-50, 50].map(n => ({ patch: {
      bridgeLivingCost: Math.max(50, base.bridgeLivingCost + n),
      retirementLivingCost: Math.max(50, base.retirementLivingCost + n) } }))
  },
  {
    id: "savings", label: "지금부터 절약 비교",
    description: "지금부터 생활비를 월 30·60만 줄여 저축한다면?",
    workingOnly: true,
    generate: (base) => [30, 60].map(n => ({ patch: { workingLivingCost: Math.max(50, (base.workingLivingCost ?? 300) - n) } }))
  },
  {
    id: "stress", label: "위기 대응 비교",
    description: "시장 충격이 왔을 때 어떻게 될까?",
    generate: () => ["mild", "severe", "2008"].map(stressTest => ({ patch: { stressTest, projectionStress: true } }))
  },
];

// 이미 은퇴했으면 퇴직 시점과 일하는 동안의 저축은 비교할 것이 없다
const availableExplorePresets = (input) => EXPLORE_PRESETS.filter(p => !p.workingOnly || !isAlreadyRetired(input));

export { EXPLORE_PRESETS, availableExplorePresets };
