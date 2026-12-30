import React, { useMemo, useState } from "react";
import { ResponsiveContainer, ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceArea, ReferenceLine, ReferenceDot } from "recharts";
import { STRESS_PRESETS } from "../../model/scenarios.js";
import { fmt만원, fmt축 } from "../../utils/formatting.js";
import { firstShortText } from "../../insights/shortfall.js";
import { TERMS } from "../../insights/terms.js";
import { Help } from "../../components/Help.jsx";
import { FLAG_ROW, chartFlags, placeFlags } from "./chartFlags.js";
import { chartPhases } from "./chartPhases.js";
import { planEvents } from "./monthlyFlow.js";

// 0 아래에만 쓰는 색. 배경 구간이나 계획 색과 겹치지 않게 둔다
const SHORT = "#dc2626", SHOCK = "#0f172a";
const AXIS = 60, RIGHT = 16;
// 계획은 실선(지금)과 점선(비교), 순자산은 짧은 점선이다. 그래프, 범례, 풍선이 같은 모양을 쓴다.
// 백업을 가져와 계획이 넷을 넘으면 색이 되풀이되므로, 같은 색의 다음 계획은 긴 점선(again)으로 그린다
const DASH = { other: "6 4", again: "14 4", worth: "2 3", shock: "8 3 2 3" };

const Sample = ({ color, dash, width = 2 }) => <svg aria-hidden="true" width="22" height="6" className="shrink-0"><line x1="0" y1="3" x2="22" y2="3" stroke={color} strokeWidth={width} strokeDasharray={dash} /></svg>;
const halo = { stroke: "#fff", strokeWidth: 3, paintOrder: "stroke", fontSize: 13 };

export function AssetChart({ scenarios, bandsById, active, isMobile }) {
  const [showShock, setShowShock] = useState(false);
  const [width, setWidth] = useState(0);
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
  const events = useMemo(() => planEvents(input, result), [input, result]);

  const firstAge = data[0].age, lastAge = data.at(-1).age;
  const flags = useMemo(() => placeFlags(chartFlags(input, result), { from: firstAge, to: lastAge, width: width - AXIS - RIGHT, overhang: RIGHT }), [input, result, firstAge, lastAge, width]);
  const shockOn = showShock && stress && band.sequenceShock;
  const lowest = Math.min(...data.flatMap(r => [...scenarios.map(s => r[`mid_${s.id}`] ?? 0), r.band?.[0] ?? 0, r.netWorth ?? 0, shockOn ? r.shock ?? 0 : 0]));
  // 지금 계획의 선에서 0이 놓이는 높이의 비율. 그 아래만 빨갛게 덧그린다
  const own = result.yearlyAssetFlow.map(y => y.financialAssets), top = Math.max(...own), bottom = Math.min(...own);
  const zeroAt = Math.min(1, Math.max(0, top / (top - bottom || 1)));
  const onTop = [...scenarios].sort((a, b) => (a.id === active.id) - (b.id === active.id));   // 지금 보는 계획을 맨 위에 그린다
  // 계획이 하나면 선 이름은 계획이 아니라 금융자산이다. 여럿이면 계획 비교가 화면 밖에 있을 때도 알아보게 여기에도 이름을 적는다
  const nameOf = s => scenarios.length > 1 ? s.name : "금융자산";
  const lineOf = s => s.id === active.id ? { color: s.color, width: 3 } : { color: s.color, dash: scenarios.find(o => o.color === s.color) === s ? DASH.other : DASH.again };
  // 집도 보증금도 없으면 순자산은 금융자산과 같은 선이다
  const worth = result.yearlyAssetFlow.some(y => y.netWorth !== y.financialAssets) && (input.housingMode === "own" ? "집 포함 순자산" : "보증금 포함 순자산");
  const at = age => result.yearlyAssetFlow.find(y => y.age === age)?.financialAssets;
  const ownFirst = result.yearlyAssetFlow[0].age;   // 비교 계획은 더 어린 나이에서 시작할 수 있다
  const spoken = [`${ownFirst}세 ${fmt만원(own[0])}`, ...events.filter(e => e.flag && e.age > ownFirst && e.age < result.simEndAge).map(e => `${e.age}세 ${e.label} ${fmt만원(at(e.age))}`), `${result.simEndAge}세 ${fmt만원(own.at(-1))}`].join(", ");
  return (
    <section aria-label="자산 그래프" className="bg-white rounded-xl border border-slate-200 p-4">
      <h2 className="text-base font-semibold">자산 흐름{scenarios.length > 1 && <span className="ml-2 text-[13px] font-normal text-slate-600">계획마다 금융자산입니다. 집은 뺐습니다.</span>}</h2>
      <ul aria-label="자산 그래프 선 안내" className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[13px] text-slate-700">
        {scenarios.map(s => <li key={s.id} className="flex items-center gap-1.5 min-w-0"><Sample {...lineOf(s)} /><span className="truncate">{nameOf(s)}</span></li>)}
        {worth && <li className="flex items-center gap-1.5"><Sample color={active.color} dash={DASH.worth} />{worth}</li>}
        <li>옅은 띠 수익률 ±{input.scenarioBandSpread}%p <Help term="옅은 띠">{TERMS.band}</Help></li>
        {lowest < 0 && <li className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="w-3 h-2.5 rounded-sm border-t-2 border-red-600 bg-red-200" />0 아래 = 돈이 모자람</li>}
        {stress && (
          <li><label className="inline-flex items-center gap-1.5 min-h-[44px] cursor-pointer select-none">
            <input type="checkbox" checked={showShock} onChange={e => setShowShock(e.target.checked)} className="w-4 h-4 accent-slate-900" />
            시장 충격 {stress.label} 보기{shockOn && <Sample color={SHOCK} dash={DASH.shock} />}
          </label></li>
        )}
      </ul>
      <p id="asset-chart-text" className="sr-only">{active.name} 금융자산: {spoken}</p>
      <div style={{ width: "100%", height: isMobile ? 260 : 310 }} role="img" aria-label="자산 흐름 차트" aria-describedby="asset-chart-text">
        <ResponsiveContainer onResize={setWidth}>
          <ComposedChart data={data} margin={{ top: 6 + FLAG_ROW * Math.max(1, ...flags.map(f => f.row + 1)), right: RIGHT, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id={`short-${active.id}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset={zeroAt} stopColor={SHORT} stopOpacity={0} /><stop offset={zeroAt} stopColor={SHORT} stopOpacity={1} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#f1f5f9" />
            <XAxis dataKey="age" interval="preserveStartEnd" tick={{ fontSize: 13 }} />
            <YAxis tick={{ fontSize: 13 }} tickFormatter={fmt축} width={AXIS} />
            {chartPhases(input, result.simEndAge).map(p => (
              <ReferenceArea key={p.phase} x1={p.x1} x2={p.x2} fill={p.fill} fillOpacity={p.opacity} />
            ))}
            {lowest < 0 && <ReferenceArea y2={0} fill={SHORT} fillOpacity={0.14} data-below-zero />}
            {lowest < 0 && <ReferenceLine y={0} stroke="#7f1d1d" strokeWidth={1.5} />}
            {flags.map(f => (
              <ReferenceLine key={`${f.age}/${f.name}`} x={f.age} shape={({ x1, y1, y2 }) => {
                const plotTop = Math.min(y1, y2), base = plotTop - 4 - f.row * FLAG_ROW;
                return <g data-flag={f.age}>
                  {!flags.some(g => g.age === f.age && g.row > f.row) && <line x1={x1} x2={x1} y1={Math.max(y1, y2)} y2={base - 10} stroke="#64748b" strokeDasharray="3 3" />}
                  <text x={x1 + (f.left ? -4 : 4)} y={base} textAnchor={f.left ? "end" : "start"} fill="#334155" {...halo}>{f.name}</text>
                </g>;
              }} />
            ))}
            <Tooltip content={({ active: on, payload, label }) => {
              const row = on && payload?.length ? data.find(d => d.age === label) : null, now = events.filter(e => e.age === label).map(e => e.label);
              return row && (
                <div className="max-w-[13rem] sm:max-w-[17rem] bg-white border border-slate-200 rounded-lg shadow-lg p-2 text-[13px] text-slate-800">
                  <div className="font-semibold mb-1">{label}세 {now.length > 0 && <span className="font-normal text-slate-600">{now.join(", ")}</span>}</div>
                  {[...scenarios.map(s => [s.id, nameOf(s), fmt만원(row[`mid_${s.id}`]), lineOf(s)]),
                    !isMobile && row.band && ["band", `수익률 ±${input.scenarioBandSpread}%p`, row.band.map(fmt만원).join(" ~ ")],
                    worth && row.netWorth !== undefined && ["worth", worth, fmt만원(row.netWorth), { color: active.color, dash: DASH.worth }],
                    shockOn && ["shock", "시장 충격", fmt만원(row.shock), { color: SHOCK, dash: DASH.shock }],
                  ].filter(Boolean).map(([key, name, value, line]) => (
                    <div key={key} className="flex items-center gap-2">{line ? <Sample {...line} /> : <span aria-hidden="true" className="w-[22px] h-2.5 shrink-0 rounded-sm" style={{ background: active.color, opacity: 0.2 }} />}<span className="truncate">{name}</span><span className="num ml-auto pl-2 whitespace-nowrap">{value}</span></div>
                  ))}
                </div>
              );
            }} />
            <Area isAnimationActive={false} type="monotone" dataKey="band" stroke="none" fill={active.color} fillOpacity={0.10} />
            {onTop.map(s => (
              <Line isAnimationActive={false} key={s.id} type="monotone" dataKey={`mid_${s.id}`} name={nameOf(s)} stroke={s.color} dot={false}
                strokeWidth={s.id === active.id ? 2.5 : 1.5} strokeDasharray={lineOf(s).dash} />
            ))}
            {bottom < 0 && (
              <Line isAnimationActive={false} type="monotone" dataKey={`mid_${active.id}`} stroke={`url(#short-${active.id})`} strokeWidth={4} dot={false} activeDot={false} className="asset-short" />
            )}
            {shockOn && <Line isAnimationActive={false} type="monotone" dataKey="shock" stroke={SHOCK} strokeWidth={1.5} strokeDasharray={DASH.shock} dot={false} />}
            {worth && <Line isAnimationActive={false} type="monotone" dataKey="netWorth" stroke={active.color} strokeWidth={1.5} strokeDasharray={DASH.worth} dot={false} className="asset-worth" />}
            {/* 처음 모자라는 나이. 글은 지금 계획에만 붙이고, 비교 계획의 나이는 계획 비교에 있다 */}
            {onTop.map(s => {
              const age = bandsById.get(s.id).mid.depletionAge, late = age > firstAge + (lastAge - firstAge) * 0.6;
              return age && (
                <ReferenceDot key={`dep-${s.id}`} x={age} y={0} r={s.id === active.id ? 6 : 4} fill={s.id === active.id ? SHORT : s.color} stroke="#fff" strokeWidth={2}
                  label={s.id === active.id ? ({ viewBox: b }) => <text x={b.x + b.width / 2 + (late ? -9 : 9)} y={b.y + b.height / 2 + (late ? 18 : -9)} textAnchor={late ? "end" : "start"} fontWeight={600} fill="#7f1d1d" {...halo}>{firstShortText(result)}</text> : undefined} />
              );
            })}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}
