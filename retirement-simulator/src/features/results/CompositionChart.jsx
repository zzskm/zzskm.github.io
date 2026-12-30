import React from "react";
import { ResponsiveContainer, ComposedChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine } from "recharts";
import { fmt만원, fmt축 } from "../../utils/formatting.js";
import { ChartKey } from "./ChartKey.jsx";

const LOAN = "대출 (−)";
// 금융자산은 파랑, 부동산은 초록 계열에서 진하기로 나누고, 대출만 빨강이다. 쌓이는 순서로 이웃한 색이 색각 이상에서도 구분되는지 확인했다
const COLOR = { "예금·현금": "#1757ac", "투자·퇴직연금": "#519ced", "주택": "#3fbf9b", "보증금": "#008571", [LOAN]: "#dc2626" };
const GROUPS = [["금융자산", ["예금·현금", "투자·퇴직연금"]], ["부동산", ["주택", "보증금"]], ["빚", [LOAN]]];

export function CompositionChart({ result, isMobile }) {
  const data = result.yearlyAssetFlow.map(y => ({
    age: y.age,
    "예금·현금": Math.max(0, y.financialSavings),
    "투자·퇴직연금": Math.max(0, y.financialInvestments),
    "주택": Math.max(0, y.houseValue),
    "보증금": Math.max(0, y.deposit),
    [LOAN]: -Math.max(0, y.mortgage) - y.homePensionLoan,
  }));
  return (
    <div>
      <h3 className="text-sm font-semibold mb-1">자산 구성 변화</h3>
      <p className="text-[13px] text-slate-600 mb-2">0보다 위는 가진 자산, 아래는 갚아야 할 대출입니다.</p>
      <ChartKey label="자산 구성 색 안내" color={COLOR} groups={GROUPS.map(([title, keys]) => ({ title, items: keys.filter(k => data.some(d => d[k] !== 0)).map(k => [k, k]) }))} />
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
                  {items.map(p => <div key={p.dataKey} className="flex items-center gap-2"><span aria-hidden="true" className="w-2.5 h-2.5 rounded-sm" style={{ background: COLOR[p.dataKey] }} />{p.dataKey}<span className="num ml-auto pl-3">{p.dataKey === LOAN ? `−${fmt만원(-p.value)}` : fmt만원(p.value)}</span></div>)}
                </div>
              );
            }} />
            <Area isAnimationActive={false} type="monotone" dataKey="예금·현금" stackId="b" stroke="#fff" strokeWidth={1.5} fill={COLOR["예금·현금"]} fillOpacity={1} />
            <Area isAnimationActive={false} type="monotone" dataKey="투자·퇴직연금" stackId="b" stroke="#fff" strokeWidth={1.5} fill={COLOR["투자·퇴직연금"]} fillOpacity={1} />
            <Area isAnimationActive={false} type="monotone" dataKey="주택" stackId="b" stroke="#fff" strokeWidth={1.5} fill={COLOR["주택"]} fillOpacity={1} />
            <Area isAnimationActive={false} type="monotone" dataKey="보증금" stackId="b" stroke="#fff" strokeWidth={1.5} fill={COLOR["보증금"]} fillOpacity={1} />
            <ReferenceLine y={0} stroke="#475569" />
            {/* 따로 쌓는다. 같은 스택에서는 다 갚은 뒤의 0이 자산 맨 위에 그려진다 */}
            <Area isAnimationActive={false} type="monotone" dataKey={LOAN} stackId="loan" stroke={COLOR[LOAN]} fill={COLOR[LOAN]} fillOpacity={0.85} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
