import React from "react";
import { ResponsiveContainer, ComposedChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceLine } from "recharts";
import { fmt만원, fmt축 } from "../../utils/formatting.js";

const LOAN = "대출 (−)";

export function CompositionChart({ result, isMobile }) {
  const data = result.yearlyAssetFlow.map(y => ({
    age: y.age,
    "저축성 자산": Math.max(0, y.financialSavings),
    "투자성 자산": Math.max(0, y.financialInvestments),
    "주택": Math.max(0, y.houseValue),
    "보증금": Math.max(0, y.deposit),
    [LOAN]: -Math.max(0, y.mortgage) - y.homePensionLoan,
  }));
  return (
    <div>
      <h3 className="text-sm font-semibold mb-1">자산 구성 변화</h3>
      <p className="text-[13px] text-slate-600 mb-2">0보다 위는 가진 자산, 아래는 갚아야 할 대출입니다.</p>
      <div style={{ width: "100%", height: isMobile ? 240 : 300 }} role="img" aria-label="자산 구성 변화 차트">
        <ResponsiveContainer>
          <ComposedChart data={data} margin={{ top: 10, right: 16, bottom: 0, left: 0 }} stackOffset="sign">
            <CartesianGrid stroke="#f1f5f9" />
            <XAxis dataKey="age" interval="preserveStartEnd" tick={{ fontSize: 13 }} />
            <YAxis tick={{ fontSize: 13 }} tickFormatter={fmt축} width={60} />
            <Tooltip content={({ active, payload, label }) => {
              const items = active && payload ? payload.filter(p => p.value !== 0) : [];
              return items.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-lg shadow-lg p-2 text-[13px] text-slate-800">
                  <div className="font-semibold mb-1">{label}세</div>
                  {items.map(p => <div key={p.dataKey} className="flex items-center gap-2"><span aria-hidden="true" className="w-2.5 h-2.5 rounded-sm" style={{ background: p.color }} />{p.dataKey}<span className="num ml-auto pl-3">{p.dataKey === LOAN ? `−${fmt만원(-p.value)}` : fmt만원(p.value)}</span></div>)}
                </div>
              );
            }} />
            <Legend wrapperStyle={{ fontSize: 13 }} formatter={text => <span className="text-slate-700">{text}</span>} />
            <Area isAnimationActive={false} type="monotone" dataKey="저축성 자산" stackId="b" stroke="#64748b" fill="#94a3b8" fillOpacity={0.8} />
            <Area isAnimationActive={false} type="monotone" dataKey="투자성 자산" stackId="b" stroke="#2563eb" fill="#3b82f6" fillOpacity={0.8} />
            <Area isAnimationActive={false} type="monotone" dataKey="주택" stackId="b" stroke="#d97706" fill="#f59e0b" fillOpacity={0.8} />
            <Area isAnimationActive={false} type="monotone" dataKey="보증금" stackId="b" stroke="#0d9488" fill="#2dd4bf" fillOpacity={0.8} />
            <ReferenceLine y={0} stroke="#475569" />
            {/* 따로 쌓는다. 같은 스택에서는 다 갚은 뒤의 0이 자산 맨 위에 그려진다 */}
            <Area isAnimationActive={false} type="monotone" dataKey={LOAN} stackId="loan" stroke="#dc2626" fill="#ef4444" fillOpacity={0.7} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
