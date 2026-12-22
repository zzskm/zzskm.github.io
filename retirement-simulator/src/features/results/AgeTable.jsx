import React, { useMemo } from "react";
import { ageBands } from "./monthlyFlow.js";

const signed = n => n > 0 ? `+${n.toLocaleString()}` : n < 0 ? `−${Math.abs(n).toLocaleString()}` : "0";
const Num = ({ children, className = "" }) => <td className={`pt-2 pl-2 text-right align-top num whitespace-nowrap ${className}`}>{children}</td>;

// 구간마다 한 달 평균 수입·지출·차이와 그 사이에 일어나는 일
export function AgeTable({ input, result }) {
  const bands = useMemo(() => ageBands(input, result), [input, result]);
  return (
    <section aria-label="연령대별 월 수입·지출" className="bg-white rounded-xl border border-slate-200 p-4">
      <h2 className="text-base font-semibold">연령대별 월 수입·지출</h2>
      <p className="text-[13px] text-slate-600 mb-1">한 달 평균, 만원(오늘 돈). 차이가 −인 동안은 모아 둔 돈에서 꺼내 씁니다.</p>
      <table className="w-full text-sm text-slate-900">
        <thead>
          <tr className="text-[13px] text-slate-600 border-b border-slate-200">
            <th scope="col" className="py-1.5 text-left font-medium">나이</th>
            {["월수입", "월지출", "차이"].map(name => <th key={name} scope="col" className="py-1.5 pl-2 text-right font-medium whitespace-nowrap">{name}</th>)}
          </tr>
        </thead>
        {bands.map(b => (
          <tbody key={b.from} className="border-b border-slate-100 last:border-b-0" data-age-band={b.from}>
            <tr>
              <th scope="row" className="pt-2 text-left font-normal"><b className="font-semibold num">{b.from === b.to ? `${b.from}세` : `${b.from}~${b.to}세`}</b> <span className="text-[13px] text-slate-600 inline-block">{b.label}</span></th>
              <Num>{b.income.toLocaleString()}</Num>
              <Num>{b.expense.toLocaleString()}</Num>
              <Num className={`font-semibold ${b.net < 0 ? "text-red-700" : ""}`}>{signed(b.net)}</Num>
            </tr>
            <tr><td colSpan={4} className="pb-2 text-[13px] text-slate-600">{b.events.map((e, n) => <span key={n} className="inline-block mr-3"><span className="num">{e.age}세</span> {e.label}</span>)}</td></tr>
          </tbody>
        ))}
      </table>
    </section>
  );
}
