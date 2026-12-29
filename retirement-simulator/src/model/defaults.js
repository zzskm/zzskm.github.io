import { ASSUMPTIONS, CURRENT_YEAR } from "./assumptions.js";
import { grossToNetAnnual } from "./taxation.js";

const UI_RANGES = {
  currentAge:               { min: 25, max: 85, step: 1, unit: "세", typedMax: 100 },
  retireAge:                { min: 25, max: 75, step: 1, unit: "세" },
  selfPensionStartAge:      { min: 55, max: 75, step: 1, unit: "세" },
  spousePensionStartAge:    { min: 55, max: 75, step: 1, unit: "세" },
  selfLifeExpectancy:       { min: 70, max: 105, step: 1, unit: "세" },
  spouseLifeExpectancy:     { min: 70, max: 105, step: 1, unit: "세" },
  spouseCurrentAge:         { min: 20, max: 85, step: 1, unit: "세", typedMax: 100 },
  spouseRetireAge:          { min: 40, max: 75, step: 1, unit: "세" },
  selfNpYears:              { min: 0, max: 40, step: 1, unit: "년" },
  spouseNpYears:            { min: 0, max: 40, step: 1, unit: "년" },
  selfNpManualMonthly:      { min: 0, max: 300, step: 1, unit: "만원/월" },
  spouseNpManualMonthly:    { min: 0, max: 300, step: 1, unit: "만원/월" },
  selfCurrentSalary:        { min: 0, max: 30000, step: 100, unit: "만원" },
  spouseCurrentSalary:      { min: 0, max: 30000, step: 100, unit: "만원" },
  salaryGrowthRate:         { min: 0, max: 8, step: 0.1, unit: "%" },   // 명목 %
  postRetireSideIncome:     { min: 0, max: 500, step: 10, unit: "만원/월", typedMax: 2000 },
  postRetireWorkUntilAge:   { min: 40, max: 80, step: 1, unit: "세", typedMax: 100 },
  investmentBalance:        { min: 0, max: 50000, step: 500, unit: "만원", typedMax: 1000000 },
  savingsBalance:           { min: 0, max: 50000, step: 500, unit: "만원", typedMax: 1000000 },
  monthlyAddSaving:         { min: 0, max: 300, step: 10, unit: "만원/월", typedMax: 2000 },
  savingsReturnRate:        { min: 0, max: 8, step: 0.1, unit: "%" },  // 명목 %
  housePrice:               { min: 0, max: 300000, step: 1000, unit: "만원", typedMax: 2000000 },
  houseInflationRate:       { min: 0, max: 10, step: 0.1, unit: "%" },  // 명목 %
  mortgageBalance:          { min: 0, max: 100000, step: 500, unit: "만원", typedMax: 1000000 },
  monthlyMortgagePayment:   { min: 0, max: 500, step: 10, unit: "만원/월", typedMax: 3000 },
  mortgageRate:             { min: 0, max: 10, step: 0.1, unit: "%" },  // 명목 %
  housingMaintenance:       { min: 0, max: 100, step: 1, unit: "만원/월", typedMax: 500 },   // 만/월
  monthlyRent:              { min: 0, max: 300, step: 5, unit: "만원/월", typedMax: 1000 },   // 만/월
  deposit:                  { min: 0, max: 200000, step: 1000, unit: "만원", typedMax: 2000000 }, // 만원
  investmentReturnRate:     { min: 0, max: 12, step: 0.1, unit: "%" },  // 명목 %
  inflationRate:            { min: 0, max: 8, step: 0.1, unit: "%" },
  scenarioBandSpread:       { min: 0, max: 4, step: 0.1, unit: "%p" },
  returnVolatility:         { min: 0, max: 30, step: 0.5, unit: "%p" },  // 명목 %p — 몬테카를로 표준편차
  workingLivingCost:        { min: 50, max: 800, step: 10, unit: "만원/월", typedMax: 3000 },
  bridgeLivingCost:         { min: 50, max: 800, step: 10, unit: "만원/월", typedMax: 3000 },
  retirementLivingCost:     { min: 50, max: 600, step: 10, unit: "만원/월", typedMax: 3000 },
  lateLifeSpendingCut:      { min: 0, max: 50, step: 1, unit: "%" },
  childCostMultiplier:      { min: 0.5, max: 2.0, step: 0.1, unit: "×" },
  downsizeAge:              { min: 40, max: 105, step: 1, unit: "세" },
  downsizeRatio:            { min: 0, max: 1, step: 0.05, unit: "" },
  downsizeCostRate:         { min: 0, max: 10, step: 0.1, unit: "%" },
  homePensionAge:           { min: 55, max: 105, step: 1, unit: "세" },
  careYears:                { min: 0, max: 15, step: 1, unit: "년" },
  careMonthlyCost:          { min: 0, max: 600, step: 10, unit: "만원/월", typedMax: 2000 },
  serviceYears:             { min: 0, max: 45, step: 1, unit: "년" },
  medicalCostMultiplier:    { min: 0.5, max: 3.0, step: 0.1, unit: "×" },
};

const PRESETS = {
  krDefault: {
    // 40세·배우자·자녀 1명은 예시 가구. 통계 기준은 DEFAULT_BENCHMARKS 참고.
    asOfYear: CURRENT_YEAR,        // 현재 나이를 입력한 연도. 해가 바뀐 뒤 불러오면 state/planYear.js가 나이를 올린다
    balanceMonth: 1,               // 잔액이 asOfYear의 몇 월 금액인지. 달이 없는 예전 계획은 1월(1년 치 모두 반영)이고, 새 계획은 state/planYear.js가 이번 달로 적는다
    currentAge: 40,
    retireAge: 60,
    selfLifeExpectancy: 90,        // 계획 수명 — 통계청 2024 40세 기대여명(남 41.9·여 47.4년 ≈ 82·87세)은 평균이라 절반은 더 오래 삼 → 보수적으로 90세
    selfPensionStartAge: 65,       // 1969년 이후 출생
    selfNpAutoMode: true,
    selfNpYears: 0,                // autoMode=true 시 자동 계산
    selfNpInputMode: "auto",       // "auto" | "manual"
    selfNpManualMonthly: 0,        // 만원/월 (manual 모드)
    selfCurrentSalary: Math.round(grossToNetAnnual(3600)), // 세전 연 3,600만 + 배우자 2,200만 = 가구소득 중위값 5,800만
    selfSalaryBasis: "gross",      // "gross" | "net" (입력 UI 표시 모드)
    // 배우자 — 중위 가구소득을 두 사람의 근로소득으로 나눈 예시
    spouseEnabled: true,
    spouseCurrentAge: 38,
    spouseRetireAge: 58,
    spouseLifeExpectancy: 90,      // 계획 수명 (본인과 동일 기준)
    spousePensionStartAge: 65,
    spouseNpAutoMode: true,
    spouseNpYears: 0,
    spouseNpInputMode: "auto",
    spouseNpManualMonthly: 0,
    spouseCurrentSalary: Math.round(grossToNetAnnual(2200)), // 만원/년, 코어는 세후 연액. 개인 중위연봉을 뜻하지 않음
    spouseSalaryBasis: "gross",    // "gross" | "net" (입력 UI 표시 모드)
    // 퇴직 후 소득
    postRetireSideIncome: 0,       // 만원/월 (본인, 세후)
    postRetireWorkUntilAge: null,  // 이 나이가 되기 전까지 번다. null이면 국민연금 시작 나이를 따라간다 — effectiveInput.js의 sideWorkEndAge
    // 순자산 중위값 23,860만을 약 24,000만으로 반올림한 예시 배분 (각 항목의 중위값 아님)
    investmentBalance: 2000,
    savingsBalance: 4000,
    savingsReturnRate: 3.0,          // 명목 % — 저축성 수익률 (스트레스 미적용)
    monthlyAddSaving: 40,
    // 주거: 주택 3억 + 금융 6천만 − 대출 1.2억 = 순자산 2.4억인 예시
    housingMode: "own",
    housingMaintenance: 25,          // 만/월 관리비 (모든 모드 공통)
    // 자가 모드 전용
    housePrice: 30000,
    houseInflationRate: 2.5,         // 명목 % — 과거 실적(한국부동산원 연 2.12%, KB 연 2.52%)의 위쪽. 기본 물가 상승률과 같다
    hasMortgage: true,
    mortgageBalance: 12000,
    monthlyMortgagePayment: 80,
    mortgageRate: 4.0,               // 명목 % — 주택대출 금리
    mortgagePriority: "surplus",     // 퇴직 후 잉여현금은 대출원금 상환에 우선 투입 (scheduled/surplus/buffered)
    allowAutoHousingConversion: false, // 사용자가 명시하지 않은 주거 처분은 실행하지 않음
    // 전세/월세 모드 전용
    deposit: 0,                      // 만원 (보증금)
    monthlyRent: 0,                  // 만/월 (월세)
    // 시장 가정 (명목 %)
    investmentReturnRate: 6.0,
    inflationRate: 2.5,
    scenarioBandSpread: 2.0,
    returnVolatility: 12.0,        // 명목 %p — 몬테카를로 연 수익률 표준편차
    salaryGrowthRate: 3.5,         // 명목 %
    // 생활비는 주거·자녀·의료비를 제외한 계획용 예시이며 조사 중위값이 아님
    workingLivingCost: 200,
    bridgeLivingCost: 220,
    retirementLivingCost: 200,
    lateLifeSpendingCut: ASSUMPTIONS.lifeCycle.lateLifeSpendingCutDefault,   // % — 75세부터 생활비를 줄이는 비율. 0이면 입력한 금액 그대로
    // 자녀 1명은 시작용 예시. 가구 상황에 따라 직접 조정
    children: [
      { id: "child-1", birthYear: 2018 },
    ],
    childCostMultiplier: 1.0,
    // 이벤트
    downsizeEnabled: false,
    downsizeAge: 65,
    downsizeRatio: 0.6,
    downsizeCostRate: ASSUMPTIONS.assetRules.downsizeCostRateDefault,   // % — 파는 집값 대비 중개보수·취득세·이사비
    homePensionEnabled: false,     // 집 축소와 함께 켜지지 않는다 — effectiveInput.js의 homePlan
    homePensionAge: 70,            // 본인 나이. 월지급금은 그때 부부 중 어린 쪽 나이로 정한다 (평균 가입 나이 72세)
    // 의료비
    medicalCostMultiplier: 1.0,    // ×배율 (0.5 = 민영보험 보장 두텁게, 2.0 = 중증질환 대비)
    applyMedicalCost: true,
    careEnabled: true,             // 간병비: 각자 생애 마지막 careYears년 동안 매달 careMonthlyCost
    careYears: ASSUMPTIONS.lifeCycle.careYearsDefault,
    careMonthlyCost: ASSUMPTIONS.lifeCycle.careMonthlyCostDefault,
    // 세제
    dcContributionEnabled: true,   // 퇴직급여: DC 적립 / 퇴직금 / 없음 — effectiveInput.js의 severanceMode
    includeSeveranceLumpSum: ASSUMPTIONS.assetRules.includeSeveranceLumpSumDefault,
    serviceYears: ASSUMPTIONS.assetRules.serviceYearsDefault,   // 지금 직장에서 일한 햇수. 퇴직금은 여기에 퇴직까지 남은 햇수를 더해 계산
    applyHealthInsurance: true,
    applyBasicPension: true,
    // C1: 시퀀스 리스크 스트레스 테스트
    stressTest: "severe",             // "none" | "mild" | "severe" | "2008"
  },
};

const KR_DEFAULTS = PRESETS.krDefault;
const SCENARIO_COLORS = ["#2563eb", "#ea580c", "#059669", "#86198f"];

export { UI_RANGES, PRESETS, KR_DEFAULTS, SCENARIO_COLORS };

