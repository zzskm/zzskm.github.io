import { buildStressRateFn } from "./stress.js";
import { ASSUMPTIONS, CURRENT_YEAR } from "./assumptions.js";
import { effectiveHousing, firstYearShare, isAlreadyRetired, retirementStartAge, serviceYearsAtRetirement, severanceMode, sideWorkEndAge } from "./effectiveInput.js";
import { netToGrossAnnual, npEmployeeRate, takeHomeFactor } from "./taxation.js";
import { homePensionQuote, growHomePensionLoan } from "./homePension.js";
import { autoPensionStartAge, pensionClaimFactor, simEndAgeFor, estimatedPensionMonthlyFor } from "./pension.js";

// 생활비를 줄이기로 한 나이부터의 배율. 입력한 금액에서 줄이는 유일한 나이별 조정이다
function lateLifeFactor(input, age, assumptions = ASSUMPTIONS) {
  return age >= assumptions.lifeCycle.lateLifeAge ? 1 - (input.lateLifeSpendingCut ?? 0) / 100 : 1;
}

function childCostAt(age, assumptions = ASSUMPTIONS) {
  if (age < 0) return 0;
  return assumptions.lifeCycle.childMonthlyCosts.find(row =>
    age >= row.minAge && age <= row.maxAge
  )?.amount ?? 0;
}

function childrenOf(input) {
  if (Array.isArray(input.children)) return input.children.filter(c => c && c.birthYear);
  return [input.child1BirthYear, input.child2BirthYear]
    .filter(Boolean)
    .map((birthYear, idx) => ({ id: `legacy-child-${idx + 1}`, birthYear }));
}

function childCostYearly(input, year, assumptions = ASSUMPTIONS) {
  let cost = 0;
  for (const child of childrenOf(input)) {
    cost += childCostAt(year - child.birthYear, assumptions) * 12;
  }
  return cost * (input.childCostMultiplier ?? 1.0);
}

function childEvents(input) {
  const events = [];
  childrenOf(input).forEach((child, i) => {
    const idx = i + 1;
    const parentAgeAt = (childAge) =>
      input.currentAge + ((child.birthYear + childAge) - CURRENT_YEAR);
    events.push({ age: parentAgeAt(19), label: `자녀${idx} 대학` });
    events.push({ age: parentAgeAt(23), label: `자녀${idx} 독립` });
  });
  const endAge = simEndAgeFor(input);
  return events.filter(e => e.age >= input.currentAge && e.age <= endAge);
}

// 연령별 의료비 본인부담 1인 기준 (만원/월). 간병비는 careCostMonthly가 따로 계산한다
function medicalCostMonthly(age, yearsFromNow, assumptions = ASSUMPTIONS) {
  const lc = assumptions.lifeCycle;
  const base = [...(lc.medicalMonthlyByAge ?? [])]
    .filter(r => age >= r.fromAge)
    .sort((a, b) => b.fromAge - a.fromAge)[0]?.amount ?? 0;
  const premium = (lc.medicalInflationRealPremium ?? 0) / 100;
  return base * Math.pow(1 + premium, yearsFromNow);
}

// 생애 마지막 N년의 간병비 1인 기준 (만원/월)
function careCostMonthly(input, age, lifeExpectancy, yearsFromNow, assumptions = ASSUMPTIONS) {
  if (!input.careEnabled || age > lifeExpectancy || age <= lifeExpectancy - input.careYears) return 0;
  return input.careMonthlyCost * Math.pow(1 + (assumptions.lifeCycle.careInflationRealPremium ?? 0) / 100, yearsFromNow);
}

// 지역가입자 건강보험료 단순 추정 (만원/년). 실제 부과 체계의 근사이며 공단 산정과 다를 수 있음.
//  - 소득: 근로·사업 등 부수입 100% + 공적연금 50%에 보험료율(7.19%)
//  - 재산: 주택·전월세를 과세표준으로 환산해 1억 공제 후 점수화 (금융자산은 부과 대상 아님)
//  - 장기요양: 건강보험료 × 13.14%
//  - 배우자가 직장가입자이고 소득·재산이 요건 이내면 피부양자(보험료 0)
function healthInsuranceYearly({ earnedIncome = 0, pensionIncome = 0, houseValue = 0, deposit = 0, monthlyRent = 0, spouseEmployed = false },
                               assumptions = ASSUMPTIONS) {
  const hi = assumptions.krPolicy.healthInsurance;
  const propertyBase = Math.max(0, houseValue) * hi.propertyAssessRatio
                     + (Math.max(0, deposit) + Math.max(0, monthlyRent) * hi.rentMonthsFactor) * hi.rentalAssessRatio;
  const incomeBase = Math.max(0, earnedIncome) + Math.max(0, pensionIncome) * hi.pensionIncomeRatio;
  if (spouseEmployed && incomeBase <= hi.dependentIncomeLimit && propertyBase <= hi.dependentPropertyLimit) return 0;
  const incomePremium = incomeBase * hi.rate;
  const points = hi.pointsPer1억 * Math.max(0, propertyBase - hi.propertyDeduction) / 10000;
  const propertyPremium = points * hi.pointValue * 12 / 10000;   // 원 → 만원
  return Math.min((incomePremium + propertyPremium) * (1 + hi.ltcRate), hi.annualCap);
}

function shortfallPeriodsOf(years) {
  const periods = [];
  for (const { age, financialAssets } of years) {
    if (!(financialAssets < 0)) continue;
    const last = periods[periods.length - 1];
    if (last && last.endAge === age - 1) {
      last.endAge = age;
      last.maxShortfall = Math.max(last.maxShortfall, -financialAssets);
    } else periods.push({ startAge: age, endAge: age, maxShortfall: -financialAssets });
  }
  const endAge = years[years.length - 1]?.age;
  return periods.map(p => ({ ...p, recovers: p.endAge < endAge }));
}

// ============================================================
// 핵심 시뮬레이션 (v4 — 본인/배우자 분리, 명목→실질 변환)
// ============================================================

function calculateScenario(input, returnRateOverride, assumptions = ASSUMPTIONS, opts = {}) {
  const lite = !!opts.lite;  // 몬테카를로용 — 연도별 상세 row 생략, 고갈/준비율만 계산
  const policy = assumptions.krPolicy;

  // ── 명목 → 실질 변환 ──────────────────────────────────────
  const inflRate = input.inflationRate / 100;
  const toReal = (nomPct) => (1 + nomPct / 100) / (1 + inflRate) - 1;
  // returnRateOverride가 함수이면 연도별 실질수익률 함수; 숫자이면 고정
  const baseRateFn = typeof returnRateOverride === "function"
    ? returnRateOverride
    : () => toReal(returnRateOverride ?? input.investmentReturnRate);
  // An explicitly selected shock comparison applies the same preset to every
  // projection, including sampled MC returns. Ordinary/legacy inputs are unchanged.
  const mean = typeof returnRateOverride === "number" ? returnRateOverride : input.investmentReturnRate;
  const alreadyRetired = isAlreadyRetired(input);
  const retireStart = retirementStartAge(input);   // 퇴직 시점. 이미 은퇴했으면 지금
  const stressRateFn = buildStressRateFn(input.stressTest, mean, retireStart, inflRate);
  const shocked = input.projectionStress === true;
  const rateFn = shocked
    ? typeof returnRateOverride === "function"
      ? age => Math.max(-1, baseRateFn(age) + stressRateFn(age) - toReal(mean))
      : stressRateFn
    : baseRateFn;
  // 짧은 첫해에는 평소 수익률만 기간만큼 줄인다. 충격은 정해진 크기의 사건이라 줄이면 거의 사라진다
  const investmentGrowth = (age, share) => share === 1 ? 1 + rateFn(age)
    : Math.max(0, Math.pow(1 + baseRateFn(age), share) + (shocked ? stressRateFn(age) - toReal(mean) : 0));
  const sg = toReal(input.salaryGrowthRate);
  const hg = toReal(input.houseInflationRate);

  // ── 본인/배우자 국민연금 (조기 −6%·연기 +7.2%/년 계수 반영) ──
  const selfNpMonthly    = estimatedPensionMonthlyFor(input, "self",   assumptions)
    * pensionClaimFactor(input.selfPensionStartAge, autoPensionStartAge(input.currentAge));
  const spouseNpMonthly  = estimatedPensionMonthlyFor(input, "spouse", assumptions)
    * pensionClaimFactor(input.spousePensionStartAge ?? 65, autoPensionStartAge(input.spouseCurrentAge ?? input.currentAge));

  // ── 세전 연봉 (DC 적립·퇴직금은 세전 기준) ──
  const selfGrossAnnual0 = netToGrossAnnual(input.selfCurrentSalary);
  // 입력한 실수령액은 올해 보험료율 기준이다. 이후에는 법에 정해진 인상만큼 줄고, 60세부터는 보험료를 내지 않는다
  const startYear = opts.year ?? CURRENT_YEAR;
  const takeHome = (gross0, ageNow) => {
    const baseNpRate = ageNow < policy.npMandatoryUntilAge ? npEmployeeRate(startYear, policy) : 0;
    const cache = new Map();
    return (personAge, year) => {
      const rate = personAge < policy.npMandatoryUntilAge ? npEmployeeRate(year, policy) : 0;
      if (!cache.has(rate)) cache.set(rate, takeHomeFactor(gross0, rate, baseNpRate, assumptions.taxModel));
      return cache.get(rate);
    };
  };
  const selfTakeHome = takeHome(selfGrossAnnual0, input.currentAge);
  const spouseTakeHome = takeHome(netToGrossAnnual(input.spouseCurrentSalary ?? 0), input.spouseCurrentAge ?? input.currentAge);

  // ── 시뮬레이션 종료 나이 (self 기준) ──────────────────────
  const selfLE   = input.selfLifeExpectancy;
  const simEndAge = simEndAgeFor(input);

  // ── 초기 자산 (2-bucket: 저축성 / 투자성) ───────────────────
  let financialSavings     = input.savingsBalance;      // 저축성 (예금·MMF, 스트레스 미적용)
  let financialInvestments = input.investmentBalance;   // 투자성 (DC/IRP·주식·ETF, 스트레스 적용)

  // 저축성 → 투자성 순으로 꺼낸다. 둘 다 바닥나면 저축성이 음수가 되어 소진을 나타낸다
  const withdraw = amount => {
    const fromSav = Math.min(Math.max(0, financialSavings), amount);
    const fromInv = Math.min(Math.max(0, financialInvestments), amount - fromSav);
    financialInvestments -= fromInv;
    financialSavings -= amount - fromInv;
  };

  // ── 주거 모드 초기화 (cascade로 변경 가능 — mutable 로컬 변수) ──
  const housing = effectiveHousing(input);   // 다른 주거 형태용으로 남겨 둔 값은 여기서 걸러진다
  let simHousingMode = housing.housingMode;
  const isOwn    = () => simHousingMode === "own";
  const isRent   = () => simHousingMode === "monthly_rent";
  const isJeonse = () => simHousingMode === "jeonse";

  let house    = housing.housePrice;
  // 주택대출: 금리·원리금은 명목 기준(월 원리금 고정 → 물가가 오르면 실질 부담은 줄어듦). 명목 잔액을 추적하고 실질로 환산해 보고
  let mortgageNom = housing.mortgageBalance;
  let mortgage    = mortgageNom;   // 실질 잔액 (연말 기준)
  const mortgagePriority = input.mortgagePriority ?? 'surplus';
  const allowAutoHousingConversion = input.allowAutoHousingConversion === true;

  // 주거비 (현재가치 기준 real)
  let curMaintenance = input.housingMaintenance ?? 0;   // 만/월
  let curMonthlyRent = housing.monthlyRent;         // 만/월
  let curDeposit     = housing.deposit;           // 만원 (보증금)

  // 관리비는 물가보다 조금 빨리, 월세는 물가만큼, 전세 보증금은 집값만큼 오른다. 나이와는 관계없다
  const hInfl      = assumptions.housingInflation;
  const hRentReal  = hInfl.rentRealAnnual;
  const hMaintReal = hInfl.maintenanceRealAnnual;
  let jeonseYearsSinceRenewal = 0;

  let bridgeShortfall = 0;
  let totalAssetsAtRetirement = 0;
  const severance = severanceMode(input);
  if (alreadyRetired) {   // 퇴직 시 금융자산 = 현재 금융자산
    financialInvestments += opts.retirementTopUp ?? 0;
    totalAssetsAtRetirement = financialSavings + financialInvestments;
  }
  let severancePaid = severance !== "lump" || alreadyRetired;   // 이미 받은 퇴직금은 지금 잔액에 들어 있다
  let downsizeDone = false;
  const downsizeEvents = [];
  // 주택연금: 월지급금과 대출 잔액은 명목으로 추적하고, 시작하지 못하면 이유를 남긴다
  let homePension = null;
  let hpMonthlyNom = 0;
  let hpLoanNom = 0;
  let hpReceivedNom = 0;   // 이자를 뺀 수령액 누계. 기초연금은 이 금액만 부채로 본다
  const years = [];

  // 유족연금 추적
  let selfSurvivorNpBonus   = 0;  // 배우자 사망 시 본인이 받을 추가 NP
  let spouseSurvivorNpBonus = 0;  // 본인 사망 시 배우자가 받을 추가 NP (계산만)
  let prevSelfAlive  = true;
  let prevSpouseAlive = input.spouseEnabled;

  const firstShare = firstYearShare(input);
  for (let age = input.currentAge; age <= simEndAge; age++) {
    const t = age - input.currentAge;
    const year = startYear + t;
    // 올해는 잔액을 넣은 달부터 남은 달만 센다. …Annual은 1년 금액이고, 실제로 더하고 뺄 때 share를 곱한다
    const share = t === 0 ? firstShare : 1;
    const months = 12 * share;
    const elapsed = t === 0 ? 0 : t - 1 + firstShare;   // 오늘부터 그해 계산을 시작할 때까지 지난 햇수
    const priceAtEnd = Math.pow(1 + inflRate, elapsed + share);

    // ── 생존 여부 ──
    const selfAlive   = age <= selfLE;
    const spouseAge   = (input.spouseCurrentAge ?? input.currentAge) + t;
    const spouseAlive = input.spouseEnabled && spouseAge <= input.spouseLifeExpectancy;

    // 유족연금: 배우자가 이번 해에 사망했을 때
    if (prevSpouseAlive && !spouseAlive && selfAlive) {
      selfSurvivorNpBonus = spouseNpMonthly * policy.survivorPensionRatio;
    }
    // 본인이 이번 해에 사망했을 때 (배우자가 받을 몫)
    if (prevSelfAlive && !selfAlive && spouseAlive) {
      spouseSurvivorNpBonus = selfNpMonthly * policy.survivorPensionRatio;
    }
    prevSelfAlive  = selfAlive;
    prevSpouseAlive = spouseAlive;

    // ── 근로 소득 ──
    const selfIsWorking   = selfAlive && age < input.retireAge;
    const spouseIsWorking = spouseAlive && spouseAge < (input.spouseRetireAge ?? 75);

    const selfSalaryAnnual   = selfIsWorking   ? input.selfCurrentSalary   * Math.pow(1 + sg, elapsed) * selfTakeHome(age, year) : 0;
    const spouseSalaryAnnual = spouseIsWorking ? (input.spouseCurrentSalary ?? 0) * Math.pow(1 + sg, elapsed) * spouseTakeHome(spouseAge, year) : 0;

    // ── DC 적립 (본인 근로기만, 세전 연봉 기준. 퇴직금을 고르면 이중으로 더하지 않는다) ──
    const dcContribAnnual = selfIsWorking && severance === "dc"
      ? (selfGrossAnnual0 * Math.pow(1 + sg, elapsed)) / assumptions.assetRules.dcAnnualContributionSalaryDivisor : 0;

    // ── 국민연금 — 노령연금에 연금소득세, 유족연금은 택일(본인+유족30% vs 유족100%)·비과세·개시나이 무관 ──
    const selfIsPension   = selfAlive   && age       >= input.selfPensionStartAge;
    const spouseIsPension = spouseAlive && spouseAge >= (input.spousePensionStartAge ?? 65);

    const npTaxKeep = 1 - policy.pensionTaxRate;
    const npPayout = (alive, ownEligible, ownMonthly, survivorMonthly) => {
      if (!alive) return 0;
      const own = ownEligible ? ownMonthly * npTaxKeep : 0;
      if (survivorMonthly > 0) return Math.max(own + survivorMonthly * policy.survivorOverlapRatio, survivorMonthly) * 12;
      return own * 12;
    };
    let selfPensionAnnual   = npPayout(selfAlive,   selfIsPension,   selfNpMonthly,   selfSurvivorNpBonus);
    let spousePensionAnnual = npPayout(spouseAlive, spouseIsPension, spouseNpMonthly, spouseSurvivorNpBonus);

    // ── 퇴직 후 일해서 버는 소득 (본인, 정한 나이가 되기 전까지. 연금을 받는 동안에도 이어질 수 있다) ──
    const selfIsRetired = selfAlive && !selfIsWorking;
    const selfIsBridge  = selfIsRetired && !selfIsPension;
    const bridgeSideAnnual = selfIsRetired && age < sideWorkEndAge(input) ? input.postRetireSideIncome * 12 : 0;

    // ── 생활비 ──
    const isAnyoneAlive = selfAlive || spouseAlive;
    const baseLivingMonthly = selfIsWorking
      ? input.workingLivingCost
      : selfIsBridge
        ? input.bridgeLivingCost
        : input.retirementLivingCost;
    // 부부로 시작한 가구에서 한 사람만 남으면 누구든 같은 비율로 줄인다
    const livingScale = (input.spouseEnabled && selfAlive !== spouseAlive) ? assumptions.lifeCycle.survivorSpendingRatio : 1.0;
    // 줄이는 시점은 본인 나이로 보고, 본인이 없으면 배우자 나이로 본다
    const cutScale = selfIsWorking ? 1 : lateLifeFactor(input, selfAlive ? age : spouseAge, assumptions);
    const livingAnnual = isAnyoneAlive ? baseLivingMonthly * 12 * cutScale * livingScale : 0;

    const childAnnual = isAnyoneAlive ? childCostYearly(input, year, assumptions) : 0;

    // ── 주택연금 시작 (부부 중 어린 쪽 나이와 그때 집값 기준. 남은 주택대출은 인출한도로 갚는다) ──
    const nominal = Math.pow(1 + inflRate, elapsed);
    if (!homePension && isOwn() && housing.homePensionEnabled && age >= input.homePensionAge && isAnyoneAlive) {
      const youngerAge = Math.min(selfAlive ? age : Infinity, spouseAlive ? spouseAge : Infinity);
      const quote = homePensionQuote({ price: house, mortgage: mortgageNom / nominal, youngerAge }, assumptions);
      homePension = { age, youngerAge, ...quote };
      if (quote.eligible) {
        hpMonthlyNom = quote.monthly * nominal;
        hpLoanNom = mortgageNom + quote.upfrontFee * nominal;
        hpReceivedNom = mortgageNom;
        mortgageNom = 0;
        downsizeEvents.push({ age, label: "주택연금 시작", liquidated: 0 });
      }
    }
    const homePensionAnnual = isAnyoneAlive ? hpMonthlyNom * 12 / nominal : 0;   // 명목 고정이라 물가만큼 실질 가치가 줄어든다
    if (hpLoanNom > 0) {
      const receivedNom = homePensionAnnual * nominal * share;
      hpLoanNom = growHomePensionLoan(hpLoanNom, receivedNom, assumptions, share);
      hpReceivedNom += receivedNom;
    }

    // ── 대출 상환 (자가 모드만) — 명목 금리로 이자 부과 후 명목 고정 원리금 상환, 실질로 환산 ──
    if (isOwn() && housing.hasMortgage && mortgageNom > 0) mortgageNom *= Math.pow(1 + (input.mortgageRate ?? 4) / 100, share);
    const mortgagePaidNom = (isOwn() && housing.hasMortgage)
      ? Math.min(mortgageNom, housing.monthlyMortgagePayment * months) : 0;
    mortgageNom = Math.max(0, mortgageNom - mortgagePaidNom);
    const mortgagePaid = mortgagePaidNom / nominal;        // 해당 연도 실질 상환액 (첫해는 남은 달 치)
    mortgage = mortgageNom / priceAtEnd;                   // 연말 실질 잔액 (house와 동일 시점)

    // ── 추가저축 (본인 근로기만) ──
    const extraSavingAnnual = selfIsWorking ? input.monthlyAddSaving * 12 : 0;

    // ── 주거비 상승 (오늘 돈 기준) ──
    curMaintenance *= Math.pow(1 + hMaintReal, share);
    if (isRent()) curMonthlyRent *= Math.pow(1 + hRentReal, share);

    // 전세: 갱신할 때마다 그동안 오른 집값만큼 보증금을 올리고, 실제로 더 내는 돈을 지출로 잡는다.
    // 보증금은 명목 금액으로 묶여 있어 갱신 전에는 실질 가치가 물가만큼 줄어든다
    let jeonseTopUpAnnual = 0;
    if (isJeonse()) {
      curDeposit /= Math.pow(1 + inflRate, share);
      jeonseYearsSinceRenewal += share;
      if (jeonseYearsSinceRenewal >= hInfl.jeonseRenewalYears) {
        const target = curDeposit * Math.pow((1 + hg) * (1 + inflRate), jeonseYearsSinceRenewal);
        jeonseTopUpAnnual = target - curDeposit;
        curDeposit = target;
        jeonseYearsSinceRenewal = 0;
      }
    }

    // ── 건강보험료 (퇴직 후, 지역가입자 추정) ──
    // 본인이 은퇴했거나, 본인 사망 후 배우자가 은퇴 상태면 세대 보험료 부과. 배우자가 근로 중이면 피부양자 요건 검토
    const selfOwnNpAnnual   = selfIsPension   ? selfNpMonthly   * 12 : 0;
    const spouseOwnNpAnnual = spouseIsPension ? spouseNpMonthly * 12 : 0;
    let healthInsAnnual = 0;
    if (input.applyHealthInsurance) {
      const property = { houseValue: house, deposit: curDeposit, monthlyRent: isRent() ? curMonthlyRent : 0 };
      if (selfIsRetired) {
        healthInsAnnual = healthInsuranceYearly({
          ...property,
          earnedIncome: bridgeSideAnnual,
          pensionIncome: selfOwnNpAnnual + (spouseIsWorking ? 0 : spouseOwnNpAnnual),
          spouseEmployed: spouseIsWorking,
        }, assumptions);
      } else if (!selfAlive && spouseAlive && !spouseIsWorking) {
        healthInsAnnual = healthInsuranceYearly({ ...property, pensionIncome: spouseOwnNpAnnual }, assumptions);
      }
    }

    // ── 노년기 의료비 ──
    const selfMedical   = selfAlive   ? medicalCostMonthly(age,      elapsed, assumptions) * 12 : 0;
    const spouseMedical = spouseAlive ? medicalCostMonthly(spouseAge, elapsed, assumptions) * 12 : 0;
    const medicalAnnual = (input.applyMedicalCost !== false)
      ? (selfMedical + spouseMedical) * (input.medicalCostMultiplier ?? 1.0) : 0;
    const careAnnual = (selfAlive ? careCostMonthly(input, age, selfLE, elapsed, assumptions) * 12 : 0)
      + (spouseAlive ? careCostMonthly(input, spouseAge, input.spouseLifeExpectancy, elapsed, assumptions) * 12 : 0);

    // ── 퇴직금 일시금 (퇴직 시점 세전 월급 기준) ──
    if (!severancePaid && age === input.retireAge && selfAlive) {
      const grossSeverance = (selfGrossAnnual0 * Math.pow(1 + sg, elapsed) / 12) * serviceYearsAtRetirement(input);
      // 퇴직소득세 단순 적용 (근속연수공제 후 6.6% 단순 가정)
      const severanceTax = grossSeverance * 0.066;
      financialSavings += grossSeverance - severanceTax;
      severancePaid = true;
    }

    // ── 수동 다운사이징 (자가 모드만) ──
    if (!downsizeDone && isOwn() && housing.downsizeEnabled && age === input.downsizeAge) {
      const liquidated = house * (1 - input.downsizeRatio);
      const cost = house * (input.downsizeCostRate ?? 0) / 100;
      // 판 집의 대출부터 갚는다. 모자라면 남은 대출이 같은 조건으로 새 집에 이어진다. 갚는 돈은 그해 돈으로 맞춘다
      const proceeds = Math.max(0, liquidated - cost);
      const repaidNom = Math.min(mortgageNom, proceeds * nominal);
      const repaid = repaidNom / nominal;
      mortgageNom -= repaidNom;
      mortgage = mortgageNom / priceAtEnd;
      financialSavings += proceeds - repaid;
      withdraw(Math.max(0, cost - liquidated));   // 차액보다 이사 비용이 크면 모아 둔 돈으로 낸다
      house = house * input.downsizeRatio;
      downsizeDone = true;
      downsizeEvents.push({ age, label: "주택 다운사이징", liquidated, cost, repaid, toSavings: proceeds - repaid, loanLeft: mortgageNom / nominal, newHouse: house });
    }

    // 퇴직 시점 금융자산 = 퇴직 해 현금흐름·수익 반영 이전 잔액 (퇴직금 일시금·다운사이징 반영 후)
    // Analysis-only investment added at retirement, not today; all amounts are real (today's money).
    if (!alreadyRetired && age === input.retireAge && opts.retirementTopUp > 0) {
      financialInvestments += opts.retirementTopUp;
    }
    if (!alreadyRetired && age === input.retireAge) totalAssetsAtRetirement = financialSavings + financialInvestments;

    // ── 주거비 집계 ──
    const maintAnnual = isAnyoneAlive ? curMaintenance * 12 : 0;
    const rentAnnual  = (isAnyoneAlive && isRent()) ? curMonthlyRent * 12 : 0;

    // ── 기초연금 (65세+, 소득인정액 하위 단순 추정) ──
    let basicPensionAnnual = 0;
    if (input.applyBasicPension !== false) {
      const bp = policy.basicPension;
      const bothAlive = selfAlive && spouseAlive;
      // 재산의 소득환산 = [(일반재산 − 기본재산액) + (금융재산 − 금융공제) − 부채] × 4% ÷ 12
      const generalAsset = house + curDeposit;
      const financialAsset = financialSavings + financialInvestments;
      const assetRecog = Math.max(0, (generalAsset - bp.assetBasicDeduction) + (financialAsset - bp.financialDeduction)
          - mortgage - hpReceivedNom / priceAtEnd)
        * bp.assetConversionRate / 12;
      const workRecog  = (Math.max(0, (selfSalaryAnnual + bridgeSideAnnual) / 12 - bp.workIncomeDeduction)
                        + Math.max(0, spouseSalaryAnnual / 12 - bp.workIncomeDeduction)) * bp.workIncomeRate;
      const recognized = assetRecog + workRecog + (selfPensionAnnual + spousePensionAnnual) / 12;
      if (recognized <= (bothAlive ? bp.incomeThresholdCouple : bp.incomeThresholdSingle)) {
        // 부부 감액은 둘 다 받을 때만 (기초연금법 제8조제1항). 선정기준액은 배우자가 받을 나이가 아니어도 부부 기준이다
        const bothReceive = bothAlive && age >= 65 && spouseAge >= 65;
        const per = bp.monthlyFull * (bothReceive ? 1 - bp.coupleReductionRate : 1);
        // 국민연금 연계 감액 단순화: NP가 기준연금액 1.5배 초과 시 절반
        const selfBp   = (selfAlive   && age       >= 65) ? per * (selfNpMonthly   > bp.monthlyFull * 1.5 ? 0.5 : 1) : 0;
        const spouseBp = (spouseAlive && spouseAge >= 65) ? per * (spouseNpMonthly > bp.monthlyFull * 1.5 ? 0.5 : 1) : 0;
        basicPensionAnnual = (selfBp + spouseBp) * 12;
      }
    }

    // ── 현금흐름 집계 (그해에 실제로 오간 돈. 대출 상환액과 보증금 인상은 이미 실제 금액이다) ──
    const income = (selfSalaryAnnual + spouseSalaryAnnual + selfPensionAnnual + spousePensionAnnual
                 + bridgeSideAnnual + basicPensionAnnual + homePensionAnnual) * share;
    const outflow = (livingAnnual + childAnnual + healthInsAnnual + medicalAnnual + careAnnual
                  + maintAnnual + rentAnnual) * share + mortgagePaid + jeonseTopUpAnnual;
    const cashflowExclSaving = income - outflow;
    const retired = age >= input.retireAge;
    // Pay essential costs and the regular mortgage first; only remaining positive cashflow
    // is directed to principal. Never force investment withdrawals just to repay debt.
    let mortgagePrepaidReal = 0;
    let mortgageFromAssetsReal = 0;
    if (retired && mortgagePriority !== 'scheduled' && isOwn() && mortgageNom > 0) {
      const fromSurplus = Math.min(Math.max(0, cashflowExclSaving), mortgageNom / nominal);
      mortgagePrepaidReal += fromSurplus;
      mortgageNom = Math.max(0, mortgageNom - fromSurplus * nominal);
      mortgage = mortgageNom / priceAtEnd;
    }
    const cashflowAfterMortgage = cashflowExclSaving - mortgagePrepaidReal;
    const extraSaving = extraSavingAnnual * share;
    const net = cashflowAfterMortgage - extraSaving;

    // ── 자산 운용 (2-bucket) ──
    const gInv = investmentGrowth(age, share);                              // 투자성 — 스트레스 적용
    const gSav = Math.pow(1 + toReal(input.savingsReturnRate), share);      // 저축성 — 스트레스 미적용, 고정

    // 먼저 모든 버킷에 수익률 적용
    financialInvestments = financialInvestments * gInv + dcContribAnnual * share;
    financialSavings     = financialSavings     * gSav;
    house = isOwn() ? house * Math.pow(1 + hg, share) : 0;

    // 근로기와 퇴직 후 모두 현금흐름 전액이 금융자산에 반영된다. 부족하면 저축성 → 투자성 순으로 꺼낸다.
    // 추가저축(월 투자 적립)은 그 잉여 중 투자성 자산으로 보내는 몫일 뿐 자산 총액을 늘리지 않는다 (이중 계산 방지).
    financialInvestments += extraSaving;
    if (net >= 0) financialSavings += net;
    else withdraw(-net);

    // Optional proactive paydown from *liquid savings only*. Keep 24 months of
    // estimated total outflow in reserve; investment and pension assets remain untouched.
    if (retired && mortgagePriority === 'buffered' && isOwn() && mortgageNom > 0) {
      const liquidReserve = Math.max(0, outflow / share * 2);
      const available = Math.max(0, financialSavings - liquidReserve);
      mortgageFromAssetsReal = Math.min(available, mortgageNom / nominal);
      if (mortgageFromAssetsReal > 0) {
        financialSavings -= mortgageFromAssetsReal;
        mortgagePrepaidReal += mortgageFromAssetsReal;
        mortgageNom = Math.max(0, mortgageNom - mortgageFromAssetsReal * nominal);
        mortgage = mortgageNom / priceAtEnd;
      }
    }

    const financialTotal = financialSavings + financialInvestments;

    // ── 자동 주거 다운그레이드 cascade (퇴직 후, 금융자산 임계값 미만) ──
    const THRESHOLD = assumptions.assetRules.housingLiquidationThreshold;
    if (age >= input.retireAge && allowAutoHousingConversion && !(hpLoanNom > 0)) {
      // Step 1: 자가 → 전세
      if (isOwn() && house > 0 && financialTotal < THRESHOLD) {
        const houseAfterMortgage = Math.max(0, house - mortgage);
        const newDeposit = houseAfterMortgage * 0.7;
        const cashOut    = houseAfterMortgage * 0.3;
        curDeposit = newDeposit;
        financialSavings += cashOut;
        house = 0; mortgage = 0; mortgageNom = 0;
        simHousingMode = "jeonse";
        jeonseYearsSinceRenewal = 0;
        downsizeEvents.push({ age, label: "자가→전세 전환 (자동)", liquidated: cashOut, deposit: newDeposit });
      }
      // Step 2: 전세 → 월세
      const financialTotalPostCascade1 = financialSavings + financialInvestments;
      if (isJeonse() && curDeposit > 0 && financialTotalPostCascade1 < THRESHOLD) {
        const fallbackDeposit = assumptions.assetRules.fallbackDepositOnRent;
        const remainDeposit = Math.min(curDeposit, fallbackDeposit);
        const recovered = curDeposit - remainDeposit;
        curDeposit = remainDeposit;
        financialSavings += recovered;
        simHousingMode = "monthly_rent";
        if (!curMonthlyRent || curMonthlyRent <= 0) {
          curMonthlyRent = assumptions.assetRules.fallbackMonthlyRent;
        }
        downsizeEvents.push({ age, label: "전세→월세 전환 (자동)", liquidated: recovered, depositRemaining: remainDeposit });
      }
    }

    const financialTotalFinal = financialSavings + financialInvestments;
    // 주택연금 대출은 집값까지만 갚는다. 집값을 넘은 대출은 상속인에게 청구하지 않는다
    const homePensionLoan = Math.min(house, hpLoanNom / priceAtEnd);
    const netWorth = financialTotalFinal + house - mortgage - homePensionLoan + curDeposit;

    if (selfIsBridge && cashflowExclSaving < 0) bridgeShortfall += -cashflowExclSaving;

    if (lite) { years.push({ age, financialAssets: Math.round(financialTotalFinal) }); continue; }

    years.push({
      age, year,
      phase: selfIsWorking ? "work" : selfIsBridge ? "bridge" : "pension",
      selfAlive, spouseAlive,
      financialSavings: Math.round(financialSavings),
      financialInvestments: Math.round(financialInvestments),
      financialAssets: Math.round(financialTotalFinal),
      houseValue: Math.round(house),
      mortgage: Math.round(mortgage),
      deposit: Math.round(curDeposit),
      housingMode: simHousingMode,
      netWorth: Math.round(netWorth),
      maintMonthly:  Math.round(curMaintenance),
      rentMonthly:   Math.round(isRent() ? curMonthlyRent : 0),
      selfSalaryMonthly:    Math.round(selfSalaryAnnual   / 12),
      spouseSalaryMonthly:  Math.round(spouseSalaryAnnual / 12),
      selfPensionMonthly:   Math.round(selfPensionAnnual  / 12),
      spousePensionMonthly: Math.round(spousePensionAnnual / 12),
      basicPensionMonthly:  Math.round(basicPensionAnnual  / 12),
      bridgeSideMonthly:    Math.round(bridgeSideAnnual   / 12),
      homePensionMonthly:   Math.round(homePensionAnnual  / 12),
      homePensionLoan:      Math.round(homePensionLoan),
      livingMonthly:        Math.round(livingAnnual       / 12),
      childMonthly:         Math.round(childAnnual        / 12),
      mortgageMonthly:      Math.round((mortgagePaid + mortgagePrepaidReal) / months),
      ...(mortgagePriority === 'scheduled' ? {} : { mortgageExtraMonthly: Math.round(mortgagePrepaidReal / months) }),
      healthInsMonthly:     Math.round(healthInsAnnual    / 12),
      medicalMonthly:       Math.round((medicalAnnual + careAnnual) / 12),   // 간병비 포함
      careMonthly:          Math.round(careAnnual         / 12),
      maintMonthlyOut:      Math.round(maintAnnual        / 12),
      rentMonthlyOut:       Math.round((rentAnnual + jeonseTopUpAnnual) / 12),
      extraSavingMonthly:   Math.round(extraSavingAnnual / 12),
      cashflowMonthly:      Math.round((net - mortgageFromAssetsReal) / months),
    });
  }

  // 금융자산이 마이너스인 해를 이어진 구간으로 묶는다. 0은 부족이 아니다 (수입으로 충당되는 경우).
  const shortfallPeriods = shortfallPeriodsOf(years);
  const depletionAge = shortfallPeriods[0]?.startAge ?? null;   // 처음 부족해지는 나이 (퇴직 전 포함)

  const bridgeYears = Math.max(0, input.selfPensionStartAge - retireStart);

  let readinessRatio;
  if (depletionAge === null) {
    const last = years[years.length - 1];
    const margin = Math.max(0, last.financialAssets);
    readinessRatio = Math.min(assumptions.assetRules.readinessMaxRatio,
      100 + (totalAssetsAtRetirement > 0 ? (margin / totalAssetsAtRetirement) * 100 : 0));
  } else {
    // 퇴직 후 기간 중 부족하지 않은 해의 비율. 부족이 한 번이라도 있으면 100%가 되지 않는다.
    const need = simEndAge - retireStart;  // 부부 최대 수명 기준
    const shortYears = years.filter(y => y.age >= retireStart && y.financialAssets < 0).length;
    readinessRatio = need > 0 ? Math.min(99, ((need + 1 - shortYears) / need) * 100) : 0;
  }

  const lastYear = years[years.length - 1] || {};

  return {
    yearlyAssetFlow: years,
    assetBucketsAtEnd: {
      savings:        lastYear.financialSavings     ?? 0,
      investments:    lastYear.financialInvestments ?? 0,
      totalFinancial: lastYear.financialAssets      ?? 0,
    },
    bridgeYears,
    bridgeShortfall:        Math.round(bridgeShortfall),
    totalAssetsAtRetirement: Math.round(totalAssetsAtRetirement),
    selfNpMonthly:    Math.round(selfNpMonthly),
    spouseNpMonthly:  Math.round(spouseNpMonthly),
    readinessRatio: Math.round(readinessRatio),
    depletionAge,
    shortfallPeriods,
    simEndAge,
    childEventList: lite ? [] : childEvents(input),
    downsizeEvents,
    homePension,
    assumptionVersion: assumptions.version,
  };
}


export { lateLifeFactor, careCostMonthly, childCostAt, childrenOf, childCostYearly, childEvents, medicalCostMonthly, healthInsuranceYearly, calculateScenario };
