import { ASSUMPTIONS } from "./assumptions.js";

// 주택연금 (한국주택금융공사, 일반주택·종신지급방식·정액형)의 단순 모델. 금액은 만원.
// 월지급금은 부부 중 어린 쪽 나이와 집 시세로 정하고, 기존 주택담보대출은 인출한도로 갚은 만큼 월지급금이 줄어든다.
function homePensionQuote({ price, mortgage = 0, youngerAge }, assumptions = ASSUMPTIONS) {
  const hp = assumptions.homePension;
  if (!(price > 0)) return { eligible: false, reason: "집값이 0이라 주택연금을 계산할 수 없습니다." };
  if (youngerAge < hp.minAge)
    return { eligible: false, reason: `부부 중 어린 사람이 ${hp.minAge}세가 되어야 계산할 수 있습니다. 시작 나이에 ${youngerAge}세입니다.` };
  if (price * hp.officialPriceRatio > hp.officialPriceLimit)
    return { eligible: false, reason: `공시가격이 ${hp.officialPriceLimit / 10000}억원을 넘어 가입할 수 없습니다. 시세 약 ${(hp.officialPriceLimit / hp.officialPriceRatio / 10000).toFixed(1)}억원까지 가입할 수 있습니다.` };
  const [monthlyPer5, monthlyCap, drawPer5, drawCap] = hp.table[Math.min(youngerAge, hp.minAge + hp.table.length - 1) - hp.minAge];
  const full = Math.min(monthlyPer5 * price / 50000, monthlyCap) / 10;      // 천원 → 만원
  const loanLimit = Math.min(drawPer5 * price / 50000, drawCap) / 10 * 2;   // 최대 인출한도는 대출한도의 50%
  if (mortgage > loanLimit * hp.maxDrawRatio)
    return { eligible: false, reason: `남은 주택대출이 주택연금으로 갚을 수 있는 한도(약 ${Math.round(loanLimit * hp.maxDrawRatio).toLocaleString()}만원)를 넘습니다. 대출을 먼저 줄여야 합니다.` };
  return { eligible: true, monthly: full * (1 - mortgage / loanLimit), fullMonthly: full, loanLimit, upfrontFee: price * hp.upfrontFeeRate };
}

// 한 해 동안 늘어난 대출 잔액 (명목). 매달 받은 돈에는 평균 반년 치 이자가 붙는다. share는 그해 가운데 계산하는 몫
function growHomePensionLoan(balance, paidThisYear, assumptions = ASSUMPTIONS, share = 1) {
  const rate = assumptions.homePension.loanGrowthRate;
  return balance * Math.pow(1 + rate, share) + paidThisYear * (1 + rate * share / 2);
}

export { homePensionQuote, growHomePensionLoan };
