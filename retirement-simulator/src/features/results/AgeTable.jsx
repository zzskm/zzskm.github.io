import React, { useMemo, useState } from "react";
import { EXPENSE, INCOME, ageBands } from "./monthlyFlow.js";

const signed = n => n > 0 ? `+${n.toLocaleString()}` : n < 0 ? `−${Math.abs(n).toLocaleString()}` : "0";
const Num = ({ children, className = "" }) => <td className={`pt-2 pl-2 text-right align-top num whitespace-nowrap ${className}`}>{children}</td>;

const items = (groups, flow) => groups.filter(([k]) => flow[k] !== 0).map(([k, label]) => `${label} ${flow[k].toLocaleString()}`).join(" · ") || "없음";

// 구간마다 한 달 평균 수입·지출·차이와 그 사이에 일어나는 일. 줄을 누르면 무엇으로 이루어졌는지 펼친다
export function AgeTable({ input, result }) {
  const bands = useMemo(() => ageBands(input, result), [input, result]);
  return (
    <section aria-label="연령대별 월 수입·지출" className="bg-white rounded-xl border border-slate-200 p-4">
      <h2 className="text-base font-semibold">연령대별 월 수입·지출</h2>
      <p className="text-[13px] text-slate-600 mb-1">한 달 평균, 만원(오늘 돈). 차이가 −면 모아 둔 돈에서 꺼내 씁니다. 줄을 누르면 항목이 나옵니다.</p>
      <table className="w-full text-sm text-slate-900">
        <thead>
          <tr className="text-[13px] text-slate-600 border-b border-slate-200">
            <th scope="col" className="py-1.5 text-left font-medium">나이</th>
            {["월수입", "월지출", "차이"].map(name => <th key={name} scope="col" className="py-1.5 pl-2 text-right font-medium whitespace-nowrap">{name}</th>)}
          </tr>
        </thead>
        {bands.map(b => <Band key={b.from} b={b} />)}
      </table>
    </section>
  );
}

// 줄 어디를 눌러도 펼쳐진다. 단추는 키보드와 화면 읽기 프로그램이 쓴다
function Band({ b }) {
  const [open, setOpen] = useState(false);
  return (
    <tbody onClick={() => setOpen(v => !v)} className="border-b border-slate-100 last:border-b-0 cursor-pointer hover:bg-slate-50" data-age-band={b.from}>
      <tr>
        <th scope="row" className="pt-2 text-left font-normal">
          <button type="button" aria-expanded={open} className="in-text flex items-start text-left rounded">
            <span aria-hidden="true" className={`w-4 shrink-0 text-[13px] leading-5 text-slate-600 ${open ? "rotate-90" : ""}`}>▸</span>
            <span><b className="font-semibold num">{b.from === b.to ? `${b.from}세` : `${b.from}~${b.to}세`}</b> <span className="text-[13px] text-slate-600 inline-block">{b.label}</span></span>
          </button>
        </th>
        <Num>{b.income.toLocaleString()}</Num>
        <Num>{b.expense.toLocaleString()}</Num>
        <Num className={`font-semibold ${b.net < 0 ? "text-red-700" : ""}`}>{signed(b.net)}</Num>
      </tr>
      <tr><td colSpan={4} className="pb-2 pl-4 text-[13px] text-slate-600">
        {b.events.map((e, n) => <span key={n} className="inline-block mr-3"><span className="num">{e.age}세</span> {e.label}</span>)}
        {open && <dl className="mt-1 text-slate-800" data-band-items>
          {[["수입", INCOME], ["지출", EXPENSE]].map(([name, groups]) => <div key={name} className="flex gap-2"><dt className="shrink-0">{name}</dt><dd className="num">{items(groups, b)}</dd></div>)}
        </dl>}
      </td></tr>
    </tbody>
  );
}
