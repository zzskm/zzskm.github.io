import React, { useMemo } from "react";
import { buildConclusion, chanceScope, chanceSentence, mcVerdict } from "../../insights/conclusion.js";
import { livingStandard, livingStandardText } from "../../insights/livingStandard.js";
import { TERMS } from "../../insights/terms.js";
import { BusyBadge } from "../../components/Busy.jsx";
import { Help } from "../../components/Help.jsx";
import { STRESS_PRESETS } from "../../model/scenarios.js";
import { householdText } from "../../state/exampleValues.js";

const BOX = { emerald: "bg-emerald-50 border-emerald-200", amber: "bg-amber-50 border-amber-200", red: "bg-red-50 border-red-200", slate: "bg-white border-slate-200" };
const ICON = { emerald: "✓", amber: "!", red: "⚠", slate: "" };

// 결론은 하나다. 제목과 색은 buildConclusion이 함께 정한다. 성공확률은 바로 아래에서 그 결론이 얼마나 흔들리는지 보여준다
// doubtful: 입력에 앞뒤가 안 맞는 곳이 있어 실제보다 좋게 나온 결과. 초록으로 칠하지 않는다
// example: 아무 값도 넣지 않은 예시 가구의 결과. examples: 아직 예시 값인 묶음
// busy: 새 성공확률을 세는 동안. mc가 있으면 앞선 입력의 결론을 흐리게 남긴다
export function Conclusion({ input, result, mc, busy, doubtful, example, examples, onSetup, onExample, onConfirm, onApplyLife90 }) {
  const rate = mc?.successRate ?? null;
  const c = useMemo(() => buildConclusion(input, result, rate), [input, result, rate]);
  const living = useMemo(() => { const s = livingStandard(input, result); return s && { level: s.level, ...livingStandardText(s) }; }, [input, result]);
  const chance = mc ? mcVerdict(mc.successRate) : null;
  const tone = !c.tone || (doubtful && c.tone === "emerald") ? "slate" : c.tone;
  return (
    <section aria-label="결론" aria-busy={busy} className={`relative rounded-xl border p-4 ${BOX[tone]}`}>
      {busy && mc && <BusyBadge />}
      <div className={busy && mc ? "opacity-60" : ""}>
      <h2 className="text-xl sm:text-2xl font-bold text-slate-900 leading-snug" data-headline tabIndex={-1}>
        {ICON[tone] && <span aria-hidden="true">{ICON[tone]} </span>}{example && "예시 가구는 "}{c.headline}
      </h2>
      {example ? (
        <p className="my-2 flex items-center gap-x-3 text-sm text-slate-900" data-example="all">
          <span className="min-w-0">{householdText(input)}의 예시 값입니다. 내 값을 넣으면 내 결과가 나옵니다.</span>
          <button type="button" onClick={onSetup} className="shrink-0 px-4 rounded-md bg-slate-900 text-white font-medium hover:bg-slate-700">내 값 넣기</button>
        </p>
      ) : examples.length > 0 && (
        <p className="my-1 flex flex-wrap items-center gap-x-3 text-sm text-slate-900" data-example="some">
          <span className="min-w-0">아직 예시 값: <b>{examples.join(" · ")}</b></span>
          <span className="flex items-center gap-1">
            <button type="button" onClick={onExample} className="px-3 rounded-md border border-slate-400 bg-white hover:bg-slate-50">내 값 넣기</button>
            <button type="button" onClick={onConfirm} className="px-2 underline underline-offset-4">맞는 값이에요</button>
          </span>
        </p>
      )}
      <p className="mt-1 text-sm text-slate-800">{c.details.join(" ")}{c.gap > 0 && <> <Help term="매달 부족액">{TERMS.gap}</Help></>}</p>
      <div className={`mt-3 pt-3 border-t border-slate-300/60 ${mc || !busy ? "" : "min-h-[8.75rem] sm:min-h-[5.5rem]"}`} role="status">
        {mc ? <>
          <p className="text-base font-semibold text-slate-900">성공확률 <span className="num" data-success-rate>{mc.successRate}%</span> · {living?.level === "below" && chance.tone === "emerald" ? "버티지만 생활이 빠듯함" : chance.text} <Help term="성공확률">{TERMS.chance}</Help></p>
          <p className="text-sm text-slate-700">{chanceSentence(result, mc)}</p>
          <p className="text-[13px] text-slate-600" data-chance-scope>{chanceScope(input)}</p>
        </> : <p className="text-sm text-slate-600">{busy ? "성공확률 계산 중…" : "성공확률을 계산하지 못했습니다."}</p>}
      </div>
      {living && (
        <div className="mt-2 pt-2 border-t border-slate-300/60" data-living-standard={living.level}>
          <p className="text-base font-semibold text-slate-900">노후 생활 수준 · {living.title} <Help term="노후 생활 수준">{TERMS.living}</Help></p>
          <p className="text-sm text-slate-700">{living.sentence}</p>
        </div>
      )}
      {input.projectionStress === true && (
        <p className="mt-2 text-sm text-slate-800">모든 결과에 시장 충격 {STRESS_PRESETS[input.stressTest]?.label ?? "없음"}을 반영했습니다.</p>
      )}
      {input.selfLifeExpectancy < 88 && (
        <div className="mt-2 text-sm text-slate-700 flex items-center gap-2 flex-wrap">
          <span>계획 수명 {input.selfLifeExpectancy}세는 {input.selfLifeExpectancy < 82 ? "평균(82~87세)보다 짧습니다" : "평균 수준입니다"}. 더 오래 사는 경우도 확인해 보세요.</span>
          <button type="button" onClick={onApplyLife90} className="px-3 rounded border border-slate-300 bg-white hover:bg-slate-50 whitespace-nowrap">90세로 확인</button>
        </div>
      )}
      </div>
    </section>
  );
}
