import React, { useMemo } from "react";
import { pickAdjustments, adjustmentOutcome } from "../../insights/adjustments.js";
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
        {insights && <p className="text-[13px] text-slate-600">{LEAD[insights.mode]}</p>}
      </div>
      {!insights ? (
        <p className="text-sm text-slate-600 min-h-[32rem] md:min-h-[11.5rem]" role="status">{failed ? "조정안을 계산하지 못했습니다." : "조정안을 계산하는 중입니다…"}</p>
      ) : (
        <ul className={`grid gap-3 md:grid-cols-3 ${busy ? "opacity-60" : ""}`}>
          {items.map(item => (
            <li key={item.key} className="rounded-lg border border-slate-200 p-3 flex flex-col" data-adjustment={item.group}>
              <h3 className="text-sm font-semibold text-slate-900">{item.label}</h3>
              <p className="text-[13px] text-slate-600 mt-0.5">{item.why}</p>
              <dl className="mt-2 mb-2 text-sm text-slate-900">
                {adjustmentOutcome(item, insights.mode).map(row => (
                  <div key={row.label} className="flex gap-2">
                    <dt className="text-slate-600 shrink-0">{row.label}</dt>
                    <dd className="num">{row.from && <>{row.from} → </>}<b>{row.to}</b></dd>
                  </div>
                ))}
              </dl>
              {canCompare && (
                <button type="button" disabled={busy} onClick={() => onCompare(item)} aria-label={`${item.label} 비교 만들기`}
                  className="mt-auto w-full rounded-md border border-slate-300 text-sm text-slate-800 hover:bg-slate-50">비교 만들기</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {insights && !canCompare && <p className="text-[13px] text-slate-600 mt-2">비교 계획은 4개까지 만들 수 있습니다. 위 탭에서 하나를 지우면 더 만들 수 있습니다.</p>}
    </section>
  );
}
