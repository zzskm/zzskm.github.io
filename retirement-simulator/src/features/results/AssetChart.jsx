import React, { useMemo, useState } from "react";
import { ResponsiveContainer, ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceArea, ReferenceLine, ReferenceDot } from "recharts";
import { STRESS_PRESETS } from "../../model/scenarios.js";
import { statusText } from "../../insights/conclusion.js";
import { fmt만원, fmt축 } from "../../utils/formatting.js";
import { TERMS } from "../../insights/terms.js";
import { Help } from "../../components/Help.jsx";
import { chartPhases } from "./chartPhases.js";

// 0 아래에만 쓰는 색. 배경 구간이나 계획 색과 겹치지 않게 둔다
const SHORT = "#dc2626";
const PHASE_LABEL = [["bg-emerald-500", "일하는 동안"], ["bg-amber-500", "연금 받기 전"], ["bg-blue-400", "연금 받는 동안"]];

export function AssetChart({ scenarios, bandsById, active, isMobile, onActivate }) {
  const [showShock, setShowShock] = useState(false);
  const input = active.input, band = bandsById.get(active.id), result = band.mid;
  const stress = input.stressTest !== "none" ? STRESS_PRESETS[input.stressTest] : null;

  const data = useMemo(() => {
    const map = new Map(result.yearlyAssetFlow.map(y => [y.age, { age: y.age }]));
    for (const s of scenarios) {
      const b = bandsById.get(s.id);
      b.mid.yearlyAssetFlow.forEach((y, idx) => {
        const row = map.get(y.age) || { age: y.age };
        row[`mid_${s.id}`] = y.financialAssets;
        if (s.id === active.id) {
          row.band = [b.pessimistic.yearlyAssetFlow[idx]?.financialAssets, b.optimistic.yearlyAssetFlow[idx]?.financialAssets];
          row.shock = b.sequenceShock?.yearlyAssetFlow[idx]?.financialAssets;
          row.netWorth = y.netWorth;
        }
        map.set(y.age, row);
      });
    }
    return Array.from(map.values()).sort((a, b) => a.age - b.age);
  }, [scenarios, bandsById, active.id]);

  const lastAge = data.at(-1).age;
  const shockOn = showShock && stress && band.sequenceShock;
  const lowest = Math.min(...data.flatMap(r => [...scenarios.map(s => r[`mid_${s.id}`] ?? 0), r.band?.[0] ?? 0, r.netWorth ?? 0, shockOn ? r.shock ?? 0 : 0]));
  // 지금 계획의 선에서 0이 놓이는 높이의 비율. 그 아래만 빨갛게 덧그린다
  const own = result.yearlyAssetFlow.map(y => y.financialAssets), top = Math.max(...own), bottom = Math.min(...own);
  const zeroAt = Math.min(1, Math.max(0, top / (top - bottom || 1)));
  return (
    <section aria-label="자산 그래프" className="bg-white rounded-xl border border-slate-200 p-4">
      <div className="flex items-baseline justify-between mb-2 flex-wrap gap-x-4 gap-y-1">
        <h2 className="text-base font-semibold">자산 흐름 <span className="text-[13px] font-normal text-slate-600">실선 금융자산 · 흐린 점선 집 포함 순자산</span></h2>
        <div className="flex items-center gap-x-3 text-[13px] text-slate-600 flex-wrap">
          <span>옅은 띠 수익률 ±{input.scenarioBandSpread}%p <Help term="옅은 띠">{TERMS.band}</Help></span>
          {PHASE_LABEL.map(([color, label]) => (
            <span key={label} className="inline-flex items-center gap-1"><span aria-hidden="true" className={`w-2 h-2 rounded-full ${color}`} />{label}</span>
          ))}
          {lowest < 0 && <span className="inline-flex items-center gap-1"><span aria-hidden="true" className="w-3 h-2.5 rounded-sm border-t-2 border-red-600 bg-red-200" />0 아래 = 돈이 모자람</span>}
          {stress && (
            <label className="inline-flex items-center gap-1.5 min-h-[44px] cursor-pointer select-none">
              <input type="checkbox" checked={showShock} onChange={e => setShowShock(e.target.checked)} className="w-4 h-4 accent-red-600" />
              시장 충격 {stress.label} 보기
            </label>
          )}
        </div>
      </div>
      <div style={{ width: "100%", height: isMobile ? 240 : 300 }} role="img" aria-label="자산 흐름 차트">
        <ResponsiveContainer>
          <ComposedChart data={data} margin={{ top: 16, right: 16, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id={`short-${active.id}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset={zeroAt} stopColor={SHORT} stopOpacity={0} /><stop offset={zeroAt} stopColor={SHORT} stopOpacity={1} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#f1f5f9" />
            <XAxis dataKey="age" interval="preserveStartEnd" tick={{ fontSize: 13 }} />
            <YAxis tick={{ fontSize: 13 }} tickFormatter={fmt축} width={60} />
            {chartPhases(input, result.simEndAge).map(p => (
              <ReferenceArea key={p.phase} x1={p.x1} x2={p.x2} fill={p.fill} fillOpacity={p.opacity} />
            ))}
            {lowest < 0 && <ReferenceArea y2={0} fill={SHORT} fillOpacity={0.14} data-below-zero />}
            {lowest < 0 && <ReferenceLine y={0} stroke="#7f1d1d" strokeWidth={1.5} />}
            {result.childEventList.map((e, idx) => <ReferenceLine key={`c${idx}`} x={e.age} stroke="#cbd5e1" strokeDasharray="3 3" />)}
            {result.downsizeEvents.map((e, idx) => <ReferenceLine key={`d${idx}`} x={e.age} stroke="#8b5cf6" strokeDasharray="4 2" />)}
            <Tooltip formatter={(v, name) => [Array.isArray(v) ? v.map(fmt만원).join(" ~ ") : fmt만원(v), name]} labelFormatter={age => `${age}세`} contentStyle={{ fontSize: 13 }} />
            <Legend wrapperStyle={{ fontSize: 13 }} formatter={text => <span className="text-slate-700">{text}</span>} />
            <Area isAnimationActive={false} type="monotone" dataKey="band" name={`수익률 ±${input.scenarioBandSpread}%p`} stroke="none" fill={active.color} fillOpacity={0.10} legendType="none" />
            {scenarios.map(s => (
              <Line isAnimationActive={false} key={s.id} type="monotone" dataKey={`mid_${s.id}`} name={s.name} stroke={s.color} dot={false}
                strokeWidth={s.id === active.id ? 2.5 : 1.5} strokeDasharray={s.id === active.id ? undefined : "5 3"} />
            ))}
            {bottom < 0 && (
              <Line isAnimationActive={false} type="monotone" dataKey={`mid_${active.id}`} stroke={`url(#short-${active.id})`} strokeWidth={4} dot={false} activeDot={false} legendType="none" tooltipType="none" className="asset-short" />
            )}
            {shockOn && (
              <Line isAnimationActive={false} type="monotone" dataKey="shock" name={`충격: ${stress.label}`} stroke={stress.color} strokeWidth={1.5} strokeDasharray="3 3" dot={false} />
            )}
            <Line isAnimationActive={false} type="monotone" dataKey="netWorth" name="순자산(주택 포함)" stroke={active.color} strokeWidth={1.2} strokeDasharray="4 3" strokeOpacity={0.45} dot={false} legendType="none" />
            {scenarios.map(s => {
              const res = bandsById.get(s.id).mid;
              return res.depletionAge && (
                <ReferenceDot key={`dep-${s.id}`} x={res.depletionAge} y={0} r={6} fill={s.id === active.id ? SHORT : s.color} stroke="#fff" strokeWidth={2}
                  label={{ value: `⚠ ${res.depletionAge}세${isMobile ? "" : " 부족"}`, ...(res.depletionAge > lastAge - (lastAge - input.currentAge) * 0.2 ? { position: "left", dy: 16 } : { position: "top" }), fontSize: 13, fontWeight: 600, fill: "#7f1d1d" }} />
              );
            })}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {scenarios.length > 1 && (
        <ul aria-label="계획 비교" className="mt-3 pt-3 border-t border-slate-100 grid gap-2 grid-cols-2 lg:grid-cols-4">
          {scenarios.map(s => {
            const res = bandsById.get(s.id).mid, selected = s.id === active.id;
            return (
              <li key={s.id}>
                <button type="button" onClick={() => onActivate(s.id)} aria-pressed={selected}
                  className={`w-full h-full text-left rounded-lg border p-2 ${selected ? "border-slate-900 bg-slate-50" : "border-slate-200 hover:border-slate-400"}`}>
                  <span className="flex items-center gap-1.5 text-[13px] text-slate-600"><span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: s.color }} /><span className="truncate">{s.name}</span></span>
                  <span className="block text-sm font-semibold text-slate-900">{res.depletionAge ? "⚠ " : "✓ "}{statusText(res)}</span>
                  <span className="block text-[13px] text-slate-600 num">{res.simEndAge}세 금융자산 {fmt만원(res.assetBucketsAtEnd.totalFinancial)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
