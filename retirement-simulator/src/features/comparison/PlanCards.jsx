import React from "react";
import { mcVerdict, statusText } from "../../insights/conclusion.js";
import { inputProblems } from "../../insights/inputProblems.js";
import { livingStandard, livingStandardText } from "../../insights/livingStandard.js";
import { fmt만원 } from "../../utils/formatting.js";

const TONE = { emerald: "text-emerald-700", amber: "text-amber-700", red: "text-red-700" };

// 계획마다 성공확률과 노후 생활 수준을 나란히 본다. 둘은 섞지 않고 따로 적는다. 누르면 그 계획을 연다
export function PlanCards({ plans, bandsById, rateOf, activeId, onActivate }) {
  return (
    <section aria-label="계획 비교하기" className="bg-white rounded-xl border border-slate-200 p-4">
      <div className="flex items-baseline gap-x-2 flex-wrap mb-3">
        <h2 className="text-base font-semibold">계획 비교</h2>
        <p className="text-[13px] text-slate-600">누르면 그 계획을 봅니다. 남는 돈과 부족은 수익률이 일정할 때 값입니다.</p>
      </div>
      <ul aria-label="계획 비교" className="grid gap-2 grid-cols-2 lg:grid-cols-4">
        {plans.map(p => (
          <li key={p.id}>
            <button type="button" onClick={() => onActivate(p.id)} aria-pressed={p.id === activeId}
              className={`flex flex-col w-full h-full text-left rounded-lg border px-1.5 py-2 sm:px-2 text-[13px] text-slate-700 ${p.id === activeId ? "border-slate-900 bg-slate-50" : "border-slate-200 hover:border-slate-400"}`}>
              <span className="flex items-center gap-1.5 max-w-full text-slate-900"><span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: p.color }} /><span className="truncate">{p.name}</span></span>
              <Numbers input={p.input} result={bandsById.get(p.id).mid} {...rateOf(p)} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Numbers({ input, result, rate, busy, fix }) {
  if (fix) return <span className="block text-sm font-semibold text-amber-800">입력을 고쳐야 결과가 나옵니다</span>;
  const living = livingStandard(input, result), doubtful = inputProblems(input).some(p => p.kind === "doubt");
  return <>
    <span className="block text-sm font-semibold text-slate-900">성공확률 {rate === undefined ? "계산 중…" : rate === null ? "모름"
      : <span className={`num text-base ${doubtful ? "" : TONE[mcVerdict(rate).tone]} ${busy ? "opacity-50" : ""}`}>{rate}%</span>}</span>
    <span className="block num">{result.depletionAge ? statusText(result) : `${result.simEndAge}세에 ${fmt만원(result.assetBucketsAtEnd.totalFinancial)} 남음`}</span>
    {living && <span className={`block ${living.level === "below" ? "text-amber-800 font-semibold" : ""}`}>생활비 {livingStandardText(living).title}</span>}
    {doubtful && <span className="block text-amber-800 font-semibold">입력 확인 필요</span>}
  </>;
}
