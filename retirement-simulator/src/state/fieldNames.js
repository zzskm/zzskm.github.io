// 입력 화면에서 부르는 이름. 백업 파일의 어느 값이 잘못됐는지 내부 이름 대신 이것으로 알려 준다
export const FIELD_NAMES = {
  asOfYear: "나이를 넣은 연도", balanceMonth: "잔액을 넣은 달",
  currentAge: "현재 나이", retireAge: "퇴직 나이", selfLifeExpectancy: "계획 수명",
  spouseEnabled: "배우자 있음", spouseCurrentAge: "배우자 현재 나이", spouseRetireAge: "배우자 퇴직 나이", spouseLifeExpectancy: "배우자 계획 수명",
  childCostMultiplier: "자녀비 배율",
  selfCurrentSalary: "본인 소득", selfSalaryBasis: "본인 소득", spouseCurrentSalary: "배우자 소득", spouseSalaryBasis: "배우자 소득", salaryGrowthRate: "연봉 상승률",
  selfNpInputMode: "본인 국민연금", selfNpManualMonthly: "본인 예상 국민연금", selfPensionStartAge: "국민연금 시작 나이", selfNpAutoMode: "가입기간 자동 계산", selfNpYears: "국민연금 가입기간",
  spouseNpInputMode: "배우자 국민연금", spouseNpManualMonthly: "배우자 예상 국민연금", spousePensionStartAge: "배우자 국민연금 시작 나이", spouseNpAutoMode: "배우자 가입기간 자동 계산", spouseNpYears: "배우자 국민연금 가입기간",
  applyBasicPension: "기초연금 반영", postRetireSideIncome: "퇴직 후 일해서 버는 월 소득", postRetireWorkUntilAge: "몇 세까지 일할지",
  includeSeveranceLumpSum: "퇴직급여", dcContributionEnabled: "퇴직급여", serviceYears: "지금 직장 근속연수",
  workingLivingCost: "지금 월 생활비", bridgeLivingCost: "퇴직 후 연금 받기 전 월 생활비", retirementLivingCost: "연금 받는 동안 월 생활비", lateLifeSpendingCut: "75세부터 생활비 줄이기",
  applyMedicalCost: "노년기 의료비 반영", medicalCostMultiplier: "의료비 배율", careEnabled: "간병비 반영", careYears: "간병 기간", careMonthlyCost: "간병비", applyHealthInsurance: "건강보험료 반영",
  savingsBalance: "예금·현금", investmentBalance: "투자·퇴직연금", investmentReturnRate: "투자 수익률", savingsReturnRate: "예금 수익률", returnVolatility: "투자 수익률이 흔들리는 폭", monthlyAddSaving: "남는 돈 중 투자로 보내는 금액",
  housingMode: "주거 형태", housePrice: "집값 (시세)", hasMortgage: "주택 대출 있음", mortgageBalance: "대출 잔액", monthlyMortgagePayment: "매달 갚는 돈 (원리금)", mortgageRate: "대출 금리",
  deposit: "보증금", monthlyRent: "월세", housingMaintenance: "월 관리비", houseInflationRate: "집값 상승률", allowAutoHousingConversion: "돈이 모자라면 월세로 옮기기",
  downsizeEnabled: "집 축소", downsizeAge: "집 줄이는 나이", downsizeRatio: "옮길 집의 값 (지금 집값 대비)", downsizeCostRate: "이사 비용", homePensionEnabled: "주택연금", homePensionAge: "주택연금 시작 나이",
  inflationRate: "물가 상승률", stressTest: "퇴직 직후 시장 충격", projectionStress: "모든 결과에 충격 반영", scenarioBandSpread: "그래프 띠의 수익률 폭",
};
