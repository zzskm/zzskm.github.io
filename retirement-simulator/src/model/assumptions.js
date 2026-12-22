

const ASSUMPTIONS = {
  version: "kr-v7-2026-12",
  krPolicy: {
    pensionReplacementRate: 0.43,       // 2026.1 연금개혁: 40년 가입 소득대체율 43% (현 가입자 전 기간 적용 가정)
    pensionAValueMonthly: 319,          // 만원/월 — 2026년 A값 3,193,511원
    npMaxBaseMonthly: 659,              // 만원/월 — 기준소득월액 상한 (B값 캡, 2026.7~2027.6)
    npMinBaseMonthly: 41,               // 만원/월 — 기준소득월액 하한 (2026.7~2027.6)
    pensionTaxRate: 0.055,              // 연금소득세 — 노령연금에 적용 (유족·기초연금 비과세). 실효세율보다 높은 보수적 가정
    maxNpYears: 40,                     // 국민연금 최대 가입연수
    npMandatoryUntilAge: 60,            // 의무가입은 60세가 되기 전까지 (국민연금법 제6조·제8조). 임의계속가입은 반영하지 않음
    npContributionRates: {              // 보험료율 일정 (국민연금법 제88조, 2025.4.2 개정). 직장인은 절반을 부담
      2026: 0.095, 2027: 0.10, 2028: 0.105, 2029: 0.11, 2030: 0.115, 2031: 0.12, 2032: 0.125, 2033: 0.13,
    },
    contributionStartAge: 25,           // 자동 가입연수/퇴직급여 계산 기준 나이
    survivorPensionRatio: 0.50,         // 유족연금 단순 가정: 사망자 NP의 50%
    survivorOverlapRatio: 0.30,         // 본인 노령연금 선택 시 유족연금 중복 지급률
    basicPension: {                     // 기초연금 단순 모델 (2026 기준)
      monthlyFull: 34.97,               // 만원/월 — 기준연금액 (349,700원)
      coupleReductionRate: 0.20,        // 부부 각 20% 감액
      incomeThresholdSingle: 247,       // 만/월 — 소득인정액 선정기준 (단독)
      incomeThresholdCouple: 395.2,     // 만/월 — 소득인정액 선정기준 (부부)
      assetBasicDeduction: 13500,       // 만원 — 일반재산 기본재산액 (대도시)
      financialDeduction: 2000,         // 만원 — 금융재산 공제
      assetConversionRate: 0.04,        // 재산 → 연소득 환산율
      workIncomeDeduction: 116,         // 만/월 — 근로소득 공제 (1인당)
      workIncomeRate: 0.7,              // 공제 후 반영률
    },
    // 지역가입자 건강보험료 추정 (실제 부과 체계의 단순 근사 — 공식 점수표 아님)
    healthInsurance: {
      rate: 0.0719,                     // 2026 건강보험료율
      ltcRate: 0.1314,                  // 장기요양보험료 = 건강보험료 × 13.14%
      pensionIncomeRatio: 0.5,          // 공적연금 소득은 50%만 반영
      pointValue: 211.5,                // 재산 점수당 금액 (원, 2026)
      propertyAssessRatio: 0.41,        // 주택 시세 → 재산세 과세표준 (공시가 현실화율 ~69% × 공정시장가액비율 60%)
      rentalAssessRatio: 0.3,           // 전월세 평가액 = (보증금 + 월세×40) × 0.3
      rentMonthsFactor: 40,
      propertyDeduction: 10000,         // 만원 — 재산 기본공제 1억
      pointsPer1억: 148,                // 공제 후 과표 1억당 재산 점수 (구간표 근사)
      dependentIncomeLimit: 2000,       // 만원/년 — 피부양자 소득 요건
      dependentPropertyLimit: 54000,    // 만원 — 피부양자 재산 과표 요건 (5.4억)
      annualCap: 5000,                  // 만원/년
    },
  },
  lifeCycle: {
    // 75세부터 생활비를 줄이는 비율의 기본값. 화면에서 보이고 바꿀 수 있다
    //  자본시장연구원 연구보고서 25-03(2025.2) 27쪽: 소득·자산을 맞춰 비교하면 전체 가구 대비 65~74세 −19.8%, 75세 이상 −32.8%
    //  → (1−0.328)/(1−0.198) = 0.84. 맞추지 않은 비교(국민노후보장패널 10차, 2022년 지출)는 60대 대비 70대 −31%지만
    //  돈이 모자라 못 쓴 몫이 섞여 있어 쓰지 않는다. https://www.kcmi.re.kr/report/report_view?report_no=1822
    lateLifeAge: 75,
    lateLifeSpendingCutDefault: 15,     // %
    // 부부 중 한 사람만 남았을 때의 생활비 비율. 가구원 수 제곱근 1/√2 = 0.71,
    // 가계동향조사 1인/2인 소비 0.65, 노후 적정생활비 개인/부부 0.66(국민노후보장패널 10차 부가조사, 2024)보다 조금 넉넉하다
    survivorSpendingRatio: 0.7,
    childMonthlyCosts: [
      { minAge: 0, maxAge: 6, amount: 50 },    // 만원/월
      { minAge: 7, maxAge: 18, amount: 80 },
      { minAge: 19, maxAge: 22, amount: 150 },
    ],
    // 의료비 본인부담 (급여 본인부담 + 비급여, 상한제 환급 후. 1인 기준, 만원/월)
    //  2025 건강보험통계연보(2026.11) 연령별 진료비 ÷ 인구 × 2024 건강보험환자 진료비 실태조사(2025.12) 본인부담률·비급여율로 계산.
    //  계산값: 50~54세 8.3, 55~59세 10.0, 60~64세 12.7, 65~69세 14.1, 70~74세 18.0, 75~79세 16.9, 80~84세 19.2, 85세 이상 18.6
    //  간병비, 일반의약품, 건강검진은 들어 있지 않다. 50세 전 의료비는 생활비에 들어 있는 것으로 본다
    //  https://www.nhis.or.kr/nhis/together/wbhaec06300m01.do , https://www.nhis.or.kr/nhis/together/wbhaec08200m01.do
    medicalMonthlyByAge: [
      { fromAge:  0, amount:  0 },
      { fromAge: 50, amount:  9 },
      { fromAge: 60, amount: 13 },
      { fromAge: 65, amount: 14 },
      { fromAge: 70, amount: 17.5 },
      { fromAge: 80, amount: 19 },
    ],
    // %/년 — 물가보다 더 오르는 폭. 같은 나이의 본인부담은 2017~2025년에 물가보다 연 0.1~1.6%p 더 늘었다 (위 자료로 계산)
    medicalInflationRealPremium: 1.5,
    // 간병비 (1인 기준, 생애 마지막 N년). 요양병원 입원비는 의료비에 이미 있으므로 간병비만, 요양원은 본인부담과 식비까지 본다
    //  기간: 요양병원·요양원 이용자의 사망 전 이용 기간 평균 707일 (기사, 2018년 사망자)
    //  금액: 요양병원 공동간병 월 60~90만원 (보건복지부 공청회 자료집, 2026.12), 감경 없는 요양원 월 약 92만원 (기사 수치로 역산한 추정)
    //  https://www.mohw.go.kr/board.es?act=view&bid=0027&list_no=1492850&mid=a10503010100 , https://www.segye.com/newsView/20261117516177
    careYearsDefault: 2,
    careMonthlyCostDefault: 90,
    careCostNote: "요양원이나 요양병원 공동간병을 쓰면 월 90만원 안팎입니다. 간병인을 혼자 쓰면 월 370만원쯤 듭니다.",
    // %/년 — 간병도우미료는 2005~2025년에 물가보다 연 1.8%p 더 올랐다 (소비자물가지수, 한국은행 ECOS 901Y009). 최근 10년은 3.1%p
    careInflationRealPremium: 1.8,
  },
  assetRules: {
    dcAnnualContributionSalaryDivisor: 12,
    readinessMaxRatio: 300,
    includeSeveranceLumpSumDefault: false,
    serviceYearsDefault: 8,             // TODO source
    housingLiquidationThreshold: 600,   // 만원 — 이 이하로 떨어지면 자동 cascade
    fallbackMonthlyRent: 80,            // 만/월 — jeonse→monthly_rent 전환 시 기본 시세
    fallbackDepositOnRent: 5000,        // 만원 — 월세 전환 후 유지할 잔존 보증금
  },
  // 주거비 상승 (물가보다 더 오르는 폭, %가 아니라 비율). 나이와는 관계없다
  //  소비자물가지수 2005~2025년 연평균 (한국은행 ECOS 901Y009): 총지수 2.27%, 월세 0.87%, 공동주택관리비 4.34%, 전기·가스 2.61%
  //  https://ecos.bok.or.kr/
  housingInflation: {
    rentRealAnnual: 0,                  // 월세는 물가보다 덜 올랐지만(−1.4%p) 기존 계약까지 섞인 평균이라 물가만큼 오른다고 본다
    maintenanceRealAnnual: 0.012,       // 관리비 입력에는 공과금도 들어가므로 관리비(+2.06%p)와 전기·가스(+0.34%p)의 가운데 값
    jeonseRenewalYears: 2,              // 갱신할 때마다 그동안 오른 집값(houseInflationRate)만큼 보증금을 올린다
  },
  // 2026 한국 근로소득세 + 4대보험 모델 (세전↔세후 변환용 — 본인 1인 기준, 부양가족·연말정산 공제 미반영)
  taxModel: {
    // 종합소득세 누진 구간 (만원/년 기준 과세표준)
    incomeBrackets: [
      { upTo:   1400, rate: 0.06 },
      { upTo:   5000, rate: 0.15 },
      { upTo:   8800, rate: 0.24 },
      { upTo:  15000, rate: 0.35 },
      { upTo:  30000, rate: 0.38 },
      { upTo:  50000, rate: 0.40 },
      { upTo: 100000, rate: 0.42 },
      { upTo: Infinity, rate: 0.45 },
    ],
    // 근로소득공제 구간표 (총급여 만원/년): 공제액 = base + (총급여 − 이전 구간 상한) × rate, 한도 2,000만
    earnedIncomeDeduction: [
      { upTo:   500, rate: 0.70, base:    0 },
      { upTo:  1500, rate: 0.40, base:  350 },
      { upTo:  4500, rate: 0.15, base:  750 },
      { upTo: 10000, rate: 0.05, base: 1200 },
      { upTo: Infinity, rate: 0.02, base: 1475 },
    ],
    earnedIncomeDeductionCap: 2000,
    personalDeduction: 150,           // 본인 기본공제 (만원)
    standardTaxCredit: 13,            // 근로자 표준세액공제 (만원)
    localTaxRate: 0.10,               // 지방소득세 (소득세의 10%)
    // 근로자 부담 4대보험 (2026): 국민연금 4.75%(상한 적용) + 건강보험 3.595% + 장기요양(건보료×13.14%) + 고용 0.9%
    socialInsurance: { np: 0.0475, hi: 0.03595, ltcOfHi: 0.1314, ei: 0.009 },
  },
  monteCarlo: {
    runs: 1000,                       // 시뮬레이션 횟수 (고정 시드 — 재현 가능. 1,000회 ≈ 0.1초)
    defaultVolatility: 12,            // 연 수익률 표준편차 (명목 %p, 혼합 포트폴리오 가정)
  },
};


const CURRENT_YEAR = new Date().getFullYear();

export { ASSUMPTIONS, CURRENT_YEAR };
