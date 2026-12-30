import React, { useLayoutEffect, useMemo, useRef } from "react";
import { buildConclusion, chanceHelp, chanceScope, horizonText, mcVerdict, retiredText } from "../../insights/conclusion.js";
import { livingStandard, livingStandardText } from "../../insights/livingStandard.js";
import { TERMS } from "../../insights/terms.js";
import { BusyBadge } from "../../components/Busy.jsx";
import { Help } from "../../components/Help.jsx";
import { STRESS_PRESETS } from "../../model/scenarios.js";
import { householdText } from "../../state/exampleValues.js";

const BOX = { emerald: "bg-emerald-50 border-emerald-200", amber: "bg-amber-50 border-amber-200", red: "bg-red-50 border-red-200", slate: "bg-white border-slate-200" };
const ICON = { emerald: "✓", amber: "!", red: "⚠", slate: "" };

// 근거 하나: 이름, 값, 한 줄 설명. 휴대폰에서는 이름과 값이 한 줄이고(값은 늘 오른쪽), 넓은 화면에서는 셋이 나란히 선다
function Fact({ label, help, value, text, textProps, ...rest }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 py-2 border-t border-slate-300/60 sm:block sm:pt-3" {...rest}>
      <p className="text-sm text-slate-700">{label} <Help term={label}>{help}</Help></p>
      <p className="ml-auto text-lg font-bold leading-snug text-slate-900">{value}</p>
      <p className="basis-full text-sm text-slate-700" {...textProps}>{text}</p>
    </div>
  );
}

// 결론은 하나다. 제목과 색은 buildConclusion이 함께 정하고, 그 근거 세 가지를 바로 아래에 둔다. 같은 사실은 한 번만 적는다
// doubtful: 입력에 앞뒤가 안 맞는 곳이 있어 실제보다 좋게 나온 결과. 초록으로 칠하지 않는다
// example: 아무 값도 넣지 않은 예시 가구의 결과. examples: 아직 예시 값인 묶음
// busy: 새 성공확률을 세는 동안. mc가 있으면 앞선 입력의 결론을 흐리게 남긴다
export function Conclusion({ input, result, mc, busy, doubtful, example, examples, onSetup, onExample, onConfirm, onApplyLife90 }) {
  const rate = mc?.successRate ?? null;
  const c = useMemo(() => buildConclusion(input, result, rate), [input, result, rate]);
  const living = useMemo(() => { const s = livingStandard(input, result); return s && { level: s.level, ...livingStandardText(s) }; }, [input, result]);
  const basis = [retiredText(input), horizonText(input, result)].filter(Boolean).join(" ");
  const tone = !c.tone || (doubtful && c.tone === "emerald") ? "slate" : c.tone;
  // 새 결론이 나오면 누른 단추(내 값 넣기, 맞는 값이에요, 90세로 확인)가 없어지기도 한다. 초점이 거기 있었으면 제목으로 옮긴다
  const title = useRef(null), held = useRef(null);
  useLayoutEffect(() => {
    if (held.current?.isConnected !== false) return;
    held.current = null;
    if (document.activeElement === document.body) title.current.focus({ preventScroll: true });
  });
  return (
    <section aria-label="결론" aria-busy={busy} onFocus={e => { held.current = e.target; }} className={`relative rounded-xl border p-4 ${BOX[tone]}`}>
      {busy && mc && <BusyBadge />}
      <div className={busy && mc ? "opacity-60" : ""}>
      <h2 ref={title} className="text-xl sm:text-2xl font-bold text-slate-900 leading-snug" data-headline tabIndex={-1}>
        {ICON[tone] && <span aria-hidden="true">{ICON[tone]} </span>}{example && "예시 가구는 "}{c.headline}
      </h2>
      {basis && <p className="mt-0.5 text-sm text-slate-700">{basis}</p>}
      {example ? (
        <p className="my-2 flex items-center gap-x-3 text-sm text-slate-900" data-example="all">
          <span className="min-w-0">{householdText(input)}의 예시 값입니다.</span>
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
      <div className={`mt-2.5 -mb-2 sm:mt-3 sm:grid sm:gap-x-6 ${living ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
        <Fact label="성공확률" help={chanceHelp(mc)} role="status" data-fact="chance" textProps={{ "data-chance-scope": true }} text={chanceScope(input, rate)}
          value={mc ? <><span className="num" data-success-rate>{mc.successRate}%</span> · {mcVerdict(mc.successRate).text}</> : busy ? "계산 중…" : "모름"} />
        <Fact label="수익률이 일정하면" help={c.gap > 0 ? `${TERMS.fixed} 매달 부족액은 ${TERMS.gap}` : TERMS.fixed} data-fact="fixed" value={c.fixed.title} text={c.fixed.text} />
        {living && <Fact label="노후 생활 수준" help={TERMS.living} data-fact="living" data-living-standard={living.level} value={living.title} text={living.sentence} />}
      </div>
      {input.projectionStress === true && (
        <p className="mt-3 text-sm text-slate-800">모든 결과에 시장 충격 {STRESS_PRESETS[input.stressTest]?.label ?? "없음"}을 반영했습니다.</p>
      )}
      {input.selfLifeExpectancy < 88 && (
        <div className="mt-2 text-sm text-slate-700 flex items-center gap-x-3">
          <span className="min-w-0">계획 수명 {input.selfLifeExpectancy}세는 {input.selfLifeExpectancy < 82 ? "평균(82~87세)보다 짧습니다" : "평균 수준입니다"}. 더 오래 사는 경우도 확인해 보세요.</span>
          <button type="button" onClick={onApplyLife90} className="shrink-0 px-3 rounded-md border border-slate-400 bg-white hover:bg-slate-50">90세로 확인</button>
        </div>
      )}
      </div>
    </section>
  );
}
