import React, { useMemo } from "react";
import { pickAdjustments, adjustmentOutcome } from "../../insights/adjustments.js";
import { SCENARIO_COLORS } from "../../model/defaults.js";
import { BusyBadge, useKeptHeight } from "../../components/Busy.jsx";

const LEAD = {
  relax: "여유가 있어 이런 선택도 할 수 있습니다.",
  improve: "효과가 큰 순서입니다.",
  "improve-weak": "한 가지만으로는 부족합니다. 여러 조정을 함께 적용해 보세요.",
};

// busy: 새 조정안을 찾는 동안. 앞선 조정안이 있으면 흐리게 남기되 누를 수는 없다
export function Adjustments({ input, insights, targets, busy, failed, canCompare, onCompare }) {
  const [box, kept] = useKeptHeight(!!insights);
  const items = useMemo(() => insights ? pickAdjustments(input, insights, targets) : [], [input, insights, targets]);
  return (
    <section ref={box} style={kept} aria-label="조정해 보기" aria-busy={busy} className="relative bg-white rounded-xl border border-slate-200 p-4">
      {busy && insights && <BusyBadge />}
      <div className="flex items-baseline gap-x-2 flex-wrap mb-3">
        <h2 className="text-base font-semibold">조정해 보기</h2>
        {insights && <p className="text-sm text-slate-600">{LEAD[insights.mode]}</p>}
      </div>
      {!insights ? (
        <p className="text-sm text-slate-600 min-h-[21rem] md:min-h-[13.5rem]" role="status">{failed ? "조정안을 계산하지 못했습니다." : "조정안을 계산하는 중입니다…"}</p>
      ) : (
        <ul className={`max-md:divide-y divide-slate-200 md:grid md:gap-3 md:grid-cols-3 ${busy ? "opacity-60" : ""}`}>
          {items.map(item => (
            <li key={item.key} className="flex flex-col max-md:py-2.5 max-md:first:pt-0 max-md:last:pb-0 md:rounded-lg md:border md:border-slate-200 md:p-3" data-adjustment={item.group}>
              <h3 className="text-sm font-semibold text-slate-900">{item.label}</h3>
              {item.why && <p className="text-sm text-slate-600 md:mt-0.5">{item.why}</p>}
              {/* 휴대폰에서는 결과와 단추를 한 줄에 둔다. 아주 좁으면 단추가 다음 줄로 가고, 숫자는 쪼개지지 않는다 */}
              <div className="max-md:mt-1 max-md:flex-wrap flex items-center justify-between gap-3 md:flex-1 md:flex-col md:items-stretch">
                <dl className="text-sm text-slate-900 md:my-2">
                  {adjustmentOutcome(item, insights.mode).map(row => (
                    <div key={row.label} className="flex gap-2">
                      <dt className="text-slate-600 shrink-0">{row.label}</dt>
                      <dd className="num">{row.from && <>{row.from} → </>}<b>{row.to}</b></dd>
                    </div>
                  ))}
                </dl>
                {canCompare && (
                  <button type="button" disabled={busy} onClick={() => onCompare(item)} aria-label={`${item.label} 비교 만들기`}
                    className="max-md:ml-auto shrink-0 px-3 rounded-md border border-slate-400 text-sm text-slate-800 hover:bg-slate-50">비교 만들기</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {insights && !canCompare && <p className="text-sm text-slate-600 mt-2">계획은 {SCENARIO_COLORS.length}개까지 비교할 수 있습니다. 하나를 지우면 더 만들 수 있습니다.</p>}
    </section>
  );
}
