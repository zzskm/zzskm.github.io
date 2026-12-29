import React from "react";
import { REWORK_GOALS, REWORK_MAX, reworkCases } from "../../insights/rework.js";
import { reworkName } from "../../state/planName.js";

const planName = (c, o) => reworkName({ retireAge: c.early ? c.retireAge : null, end: o.end, income: o.income });

// 성공확률 목표마다 퇴직 후 얼마를 벌어야 하는지. 조정안보다 오래 걸려 나중에 채워진다
export function Rework({ input, rework, failed, canCompare, onCompare }) {
  if (!reworkCases(input).length) return null;
  return (
    <section aria-label="퇴직 후 일하기" aria-busy={!rework && !failed} className="bg-white rounded-xl border border-slate-200 p-4">
      <h2 className="text-base font-semibold">퇴직 후 일하기</h2>
      <p className="text-[13px] text-slate-600 mb-3">성공확률을 올리려면 한 달에 얼마를 벌어야 하는지 찾았습니다(세후, 오늘 돈).{input.postRetireSideIncome > 0 && " 이미 넣은 소득을 합친 금액입니다."}{canCompare && " 금액을 누르면 비교 계획을 만듭니다."}</p>
      {!rework ? (
        <p className="text-sm text-slate-600 min-h-[8rem]" role="status">{failed ? "필요한 소득을 계산하지 못했습니다." : "필요한 소득을 계산하는 중입니다…"}</p>
      ) : (
        <div className="grid gap-5 md:grid-cols-2">
          {rework.map(c => <Case key={c.retireAge} c={c} spouseWorks={input.spouseEnabled && input.spouseCurrentSalary > 0 && input.spouseRetireAge > input.spouseCurrentAge} canCompare={canCompare} onCompare={onCompare} />)}
        </div>
      )}
      {rework && <p className="text-[13px] text-slate-600 mt-3">다시 일하면서 국민연금을 더 내거나 직장 건강보험에 드는 것은 반영하지 않았습니다.</p>}
    </section>
  );
}

const Amount = ({ o }) => <><b className="font-semibold whitespace-nowrap">월 약 {o.income}만원</b><span className="block text-[13px] text-slate-600">성공확률 {o.rate}%</span></>;

function Case({ c, spouseWorks, canCompare, onCompare }) {
  const title = c.retired ? "지금부터 다시 일하면" : `${c.retireAge}세에 퇴직하면`;
  const ends = c.rows[0]?.options.map(o => o.end) ?? [];
  const hopeless = c.rows.length > 0 && c.rows[0].options.every(o => o.income === null);
  const partly = !hopeless && c.rows.some(r => r.options.some(o => o.income === null));
  return (
    <div data-rework={c.retireAge}>
      <h3 className="text-sm font-semibold text-slate-900">{title} <span className="font-normal text-slate-600">· {c.early ? "" : "지금 "}성공확률 <span className="num">{c.rate}%</span></span></h3>
      {c.early && <p className="text-[13px] text-slate-600">본인만 일찍 퇴직하는 경우입니다.{spouseWorks && " 배우자는 계획대로 일합니다."}</p>}
      {c.rows.length === 0 ? <p className="mt-1 text-sm text-slate-800">이미 성공확률 {REWORK_GOALS.at(-1)}% 이상이라 더 찾을 목표가 없습니다.</p>
        : hopeless ? <p className="mt-1 text-sm text-slate-800">월 {REWORK_MAX}만원을 벌어도 성공확률이 {c.rows[0].goal}%가 되지 않습니다. 재취업만으로는 어렵습니다.</p>
        : <table className="mt-1 w-full text-sm text-slate-900" aria-label={`${title} 필요한 월 소득`}>
          <thead>
            <tr className="text-[13px] text-slate-600 border-b border-slate-200">
              <th scope="col" className="py-1.5 text-left font-medium">목표</th>
              {ends.map(end => <th key={end} scope="col" className="py-1.5 pl-2 text-right font-medium">{end}세까지 일하면</th>)}
            </tr>
          </thead>
          <tbody>
            {c.rows.map(row => (
              <tr key={row.goal} className="border-b border-slate-100 last:border-b-0">
                <th scope="row" className="py-1 text-left font-normal whitespace-nowrap"><b className="font-semibold num">{row.goal}%</b> 이상</th>
                {row.options.map(o => <td key={o.end} className="py-1 pl-2 text-right num">
                  {o.income === null ? <span className="text-slate-600">어려움</span>
                    : canCompare ? <button type="button" onClick={() => onCompare({ label: planName(c, o), patch: o.patch })}
                        aria-label={`월 약 ${o.income}만원, ${o.end}세까지 벌어 성공확률 ${o.rate}%인 계획 만들기`}
                        className="px-2 rounded-md border border-slate-300 text-right leading-tight hover:bg-slate-50 whitespace-nowrap"><Amount o={o} /></button>
                    : <Amount o={o} />}
                </td>)}
              </tr>
            ))}
          </tbody>
        </table>}
      {partly && <p className="text-[13px] text-slate-600">‘어려움’은 월 {REWORK_MAX}만원을 벌어도 닿지 않는다는 뜻입니다.</p>}
    </div>
  );
}
