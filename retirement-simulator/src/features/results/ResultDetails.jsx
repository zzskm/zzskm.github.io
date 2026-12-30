import React, { useState } from "react";
import { STRESS_PRESETS } from "../../model/scenarios.js";
import { homePlan, isAlreadyRetired, movesToRent, retirementStartAge } from "../../model/effectiveInput.js";
import { npYearsFor } from "../../model/pension.js";
import { analyzeRisk } from "../../insights/analyzer.js";
import { fmt그대로, fmt만원, fmt월만원 } from "../../utils/formatting.js";
import { CashflowChart } from "./CashflowChart.jsx";
import { CompositionChart } from "./CompositionChart.jsx";

const ageText = age => age === null ? "부족 없음" : `${age}세부터 부족`;

function Facts({ title, note, rows }) {
  return (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      {note && <p className="text-sm text-slate-600">{note}</p>}
      <dl className="mt-1 text-sm">
        {rows.filter(Boolean).map(([label, value, sub]) => (
          <div key={label} className="flex justify-between gap-4 py-1.5 border-b border-slate-100">
            <dt className="text-slate-700 shrink-0">{label}</dt>
            <dd className="text-right text-slate-900"><span className="font-semibold num">{value}</span>{sub && <span className="block text-[13px] text-slate-600">{sub}</span>}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function numberRows(input, result, mc, mcEndAge) {
  const retired = isAlreadyRetired(input), start = retirementStartAge(input), risk = analyzeRisk(input, result);
  return [
    [retired ? "현재 금융자산" : "퇴직 시 금융자산", fmt만원(result.totalAssetsAtRetirement), retired ? "집은 뺀 금액입니다" : `${input.retireAge}세, 집은 뺀 금액입니다`],
    ["퇴직 후 연금 받기 전", `${result.bridgeYears}년`, result.bridgeYears ? `${start}~${input.selfPensionStartAge}세 · 모아 둔 돈에서 ${fmt만원(result.bridgeShortfall)} 꺼내 씁니다` : null],
    ["본인 국민연금", fmt월만원(result.selfNpMonthly), `${input.selfPensionStartAge}세부터${input.selfNpInputMode === "manual" ? "" : ` · 가입 ${npYearsFor(input)}년`}`],
    input.spouseEnabled && ["배우자 국민연금", fmt월만원(result.spouseNpMonthly), `배우자 ${input.spousePensionStartAge}세부터`],
    risk.worstAge !== null && ["적자가 가장 큰 해", `월 ${fmt그대로(risk.worstMonthly)}`, `${risk.worstAge}세`],
    mc && [`${mcEndAge}세 금융자산 범위`, `${fmt만원(mc.p10Final)} ~ ${fmt만원(mc.p90Final)}`, `나쁜 쪽·좋은 쪽 10%씩 뺀 범위 · 가운데 ${fmt만원(mc.p50Final)}${mc.p10Final < 0 ? " · 음수는 부족액" : ""}`],
  ];
}

function conditionRows(input, result, t) {
  const target = t.readinessInvestmentTarget;
  return [
    !t.alreadyRetired && ["퇴직 나이", t.earliest === null ? "75세까지 없음" : `${t.earliest}세부터`],
    ["지금 더 있어야 할 예금", t.additionalAssets === null ? "찾지 못함" : t.additionalAssets === 0 ? "없음" : fmt만원(t.additionalAssets)],
    !t.alreadyRetired && ["퇴직할 때 더 있어야 할 투자자산", target.shortBeforeRetirement ? "해결 안 됨" : target.additionalAtRetirement === null ? "찾지 못함" : target.additionalAtRetirement === 0 ? "없음" : fmt만원(target.additionalAtRetirement), target.shortBeforeRetirement ? "퇴직 전에 이미 부족합니다" : null],
    !t.alreadyRetired && ["퇴직 전에 줄여야 할 월 지출", t.monthlySaving === null ? "찾지 못함" : t.monthlySaving === 0 ? "없음" : `${t.monthlySaving.toLocaleString()}만원`],
    ["연금 받는 동안의 월 생활비", t.spending === null ? "찾지 못함" : `${t.spending.toLocaleString()}만원까지`],
  ];
}

function badCaseRows(input, band, t) {
  const other = !input.projectionStress && band.sequenceShock && input.stressTest !== "severe" ? STRESS_PRESETS[input.stressTest] : null;
  return [
    [`수익률이 해마다 ${input.scenarioBandSpread}%p 낮으면`, ageText(band.pessimistic.depletionAge)],
    [`${isAlreadyRetired(input) ? "지금부터" : "퇴직 직후"} 시장 충격 ${STRESS_PRESETS.severe.label}`, ageText(t.shock.depletionAge)],
    other && [`시장 충격 ${other.label}`, ageText(band.sequenceShock.depletionAge)],
    [`${t.longevity.endAge}세까지 살면`, ageText(t.longevity.depletionAge)],
  ];
}

function notes(input, result) {
  const list = [analyzeRisk(input, result).cause];
  if (input.housingMode === "own" && input.hasMortgage) {
    const paid = result.yearlyAssetFlow.find(y => y.age >= input.retireAge && y.mortgage === 0)?.age;
    const how = { scheduled: "정해진 원리금만 갚습니다", surplus: "남는 돈으로 원금을 먼저 갚습니다", buffered: "2년 치 지출을 남기고 예금으로 원금을 갚습니다" }[input.mortgagePriority ?? "surplus"];
    const sale = result.downsizeEvents.find(e => e.label === "주택 다운사이징" && e.repaid > 0);
    if (sale) list.push(`${sale.age}세에 집을 줄이면서 차액으로 대출 ${fmt만원(sale.repaid)}을 갚습니다.${sale.loanLeft > 0 ? ` 남은 ${fmt만원(sale.loanLeft)}은 새 집에 이어집니다.` : ""}`);
    list.push(`퇴직 후 대출은 ${how}. ${paid === undefined ? "계획 기간 안에 다 갚지 못합니다." : paid <= retirementStartAge(input) ? "퇴직할 때는 대출이 남지 않습니다." : `${paid}세에 다 갚습니다.`}`);
  }
  if (input.housingMode === "own") list.push(movesToRent(input)
    ? `${homePlan(input) === "downsize" ? "집을 줄인 뒤에도" : "퇴직 후"} 금융자산이 바닥나면 집을 팔고 보증금과 월세로 옮긴다고 봅니다. 월세는 전국 중간값이라 지역에 따라 크게 다릅니다.`
    : "집은 자동으로 팔지 않습니다. 직접 고른 집 축소와 주택연금만 반영합니다.");
  list.push("대출은 고정 금리로 1년 단위로 계산하고 중도상환수수료는 넣지 않았습니다. 연금계좌의 출금 가능 나이와 인출 세금도 따로 나누지 않습니다.");
  return list;
}

// busy: mc와 targets가 앞선 입력의 값이다. mcEndAge는 mc를 낸 입력의 끝 나이다
export function ResultDetails({ input, band, mc, mcEndAge, targets, busy, isMobile }) {
  const [open, setOpen] = useState(false);
  const result = band.mid;
  return (
    <details className="bg-white rounded-xl border border-slate-200" data-result-details onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="p-4 select-none flex items-baseline gap-2 flex-wrap">
        <span aria-hidden="true" className="chev text-slate-600 text-[13px]">▶</span>
        <span className="text-base font-semibold">자세히</span>
        <span className="text-sm text-slate-600">그래프, 버티는 조건, 나쁜 경우</span>
      </summary>
      {open && (
        <div className="px-4 pb-4 space-y-6">
          <div className={`grid gap-6 md:grid-cols-2 ${busy && targets ? "opacity-60" : ""}`} aria-busy={busy}>
            <Facts title="주요 숫자" rows={numberRows(input, result, mc, mcEndAge)} />
            <div className="space-y-6">
              {targets ? <>
                <Facts title="끝까지 버티는 조건" note="수익률이 일정할 때, 하나씩만 바꿔 찾은 값입니다." rows={conditionRows(input, result, targets)} />
                <Facts title="나쁜 경우" rows={badCaseRows(input, band, targets)} />
              </> : <p className="text-sm text-slate-600" role="status">조건을 계산하는 중입니다…</p>}
            </div>
          </div>
          <CashflowChart result={result} isMobile={isMobile} />
          <CompositionChart result={result} isMobile={isMobile} />
          <div>
            <h3 className="text-sm font-semibold">참고</h3>
            <ul className="mt-1 text-sm text-slate-700 list-disc pl-5 space-y-1">{notes(input, result).map(text => <li key={text}>{text}</li>)}</ul>
          </div>
        </div>
      )}
    </details>
  );
}
