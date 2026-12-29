import React, { useMemo } from "react";
import { ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine } from "recharts";
import { INCOME, EXPENSE, groupMonthlyFlow, ageBands } from "./monthlyFlow.js";

// 수입은 찬 색, 지출은 따뜻한 색이다. 수입끼리, 지출끼리는 색각 이상에서도 구분되는지 확인했다. 수입은 0 위, 지출은 0 아래에 놓인다
const COLOR = { work: "#257de0", pension: "#00b894", other: "#008a17", living: "#f2a600", housing: "#c92a2a", medical: "#ee7fac", children: "#a34a00" };
const NET = "차이(수입−지출)";

function Key({ title, sign, groups }) {
  return groups.length > 0 && (
    <li className="flex items-center gap-x-3 gap-y-1 flex-wrap"><b className="font-semibold text-slate-900">{title} ({sign})</b>
      {groups.map(([k, name]) => <span key={k} className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="w-3 h-3 rounded-sm" style={{ background: COLOR[k] }} />{name}</span>)}
    </li>
  );
}

export function CashflowChart({ input, result, isMobile }) {
  const rows = useMemo(() => result.yearlyAssetFlow.map(groupMonthlyFlow), [result]);
  const bands = useMemo(() => ageBands(input, result), [input, result]);
  const used = groups => groups.filter(([key]) => rows.some(r => r[key] !== 0));
  const income = used(INCOME), expense = used(EXPENSE);
  const data = rows.map(r => ({ age: r.age, net: r.net, ...Object.fromEntries([...income.map(([k]) => [k, r[k]]), ...expense.map(([k]) => [k, -r[k]])]) }));
  const parts = (groups, flow) => groups.filter(([k]) => flow[k] !== 0).map(([k, label]) => `${label} ${flow[k].toLocaleString()}`).join(" · ") || "없음";
  return (
    <div>
      <h3 className="text-sm font-semibold mb-1">월 현금흐름</h3>
      <p className="text-[13px] text-slate-600 mb-2">0보다 위는 수입, 아래는 지출입니다. 의료에는 간병비, 대출에는 남는 돈으로 미리 갚은 원금이 들어 있습니다.</p>
      <ul aria-label="월 현금흐름 색 안내" className="mb-2 text-[13px] text-slate-700 space-y-1">
        <Key title="수입" sign="+" groups={income} />
        <Key title="지출" sign="−" groups={expense} />
        <li className="flex items-center gap-1.5"><span aria-hidden="true" className="w-4 border-t-2 border-slate-900" />{NET}</li>
      </ul>
      <div style={{ width: "100%", height: isMobile ? 260 : 320 }} role="img" aria-label="월 현금흐름 차트">
        <ResponsiveContainer>
          <ComposedChart data={data} margin={{ top: 10, right: 16, bottom: 0, left: 0 }} stackOffset="sign">
            <CartesianGrid stroke="#f1f5f9" />
            <XAxis dataKey="age" interval="preserveStartEnd" tick={{ fontSize: 13 }} />
            <YAxis tick={{ fontSize: 13 }} width={50} />
            <Tooltip content={({ active, payload, label }) => {
              const row = active && payload?.length ? rows.find(r => r.age === label) : null;
              return row && (
                <div className="bg-white border border-slate-200 rounded-lg shadow-lg p-2 text-[13px] text-slate-800">
                  <div className="font-semibold mb-1">{label}세</div>
                  {[...income, ...expense].filter(([k]) => row[k] !== 0).map(([k, name]) => (
                    <div key={k} className="flex items-center gap-2"><span aria-hidden="true" className="w-2.5 h-2.5 rounded-sm" style={{ background: COLOR[k] }} />{name}<span className="num ml-auto pl-3">{EXPENSE.some(([e]) => e === k) ? "−" : "+"}{row[k].toLocaleString()}만원</span></div>
                  ))}
                  <div className="flex justify-between gap-3 border-t border-slate-100 mt-1 pt-1 font-semibold"><span>차이</span><span className="num">{row.net.toLocaleString()}만원</span></div>
                </div>
              );
            }} />
            {[...income, ...expense].map(([k, name]) => <Bar isAnimationActive={false} key={k} dataKey={k} name={name} stackId="a" fill={COLOR[k]} />)}
            <ReferenceLine y={0} stroke="#0f172a" strokeWidth={1.5} />
            <Line isAnimationActive={false} type="monotone" dataKey="net" name={NET} stroke="#0f172a" strokeWidth={2} dot={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <ul aria-label="연령대별 월 수입·지출 항목" className="mt-2 text-[13px] text-slate-700 space-y-1.5">
        {bands.map(b => <li key={b.from}><b className="num">{b.from === b.to ? b.from : `${b.from}~${b.to}`}세</b> 수입: {parts(INCOME, b)} / 지출: {parts(EXPENSE, b)}</li>)}
      </ul>
    </div>
  );
}
