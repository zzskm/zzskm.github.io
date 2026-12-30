import React, { useEffect, useRef } from "react";
import { usePopover } from "../../components/hooks.js";

const LIST_WIDTH = 448;
const Dot = ({ color }) => <span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: color }} />;

// 계획을 골라 열고 지운다. 넓은 화면에서는 탭이고, 탭이 다 들어가지 않는 좁은 화면에서는 단추 하나와 목록이다
export function PlanSwitch({ narrow, ...props }) {
  return narrow ? <PlanPicker {...props} /> : <PlanTabs {...props} />;
}

// 이름 옆에 붙는 성공확률. label이면 무슨 숫자인지도 보이게 적는다
function Status({ fix, rate, busy, label }) {
  if (fix) return "입력 확인";
  return <><span className={label ? "" : "sr-only"}>성공확률 </span>{rate === undefined ? "계산 중" : rate === null ? "모름" : <span className={busy ? "opacity-50" : ""}>{rate}%</span>}</>;
}

function PlanTabs({ plans, activeId, rateOf, onOpen, onRemove }) {
  // 네 개까지는 이름을 줄여 모두 보인다. 백업을 가져와 더 많으면 옆으로 넘기고, 고른 계획은 늘 보이게 한다
  const strip = useRef(null), many = plans.length > 4;
  useEffect(() => {
    const tab = strip.current?.querySelector("[aria-current]")?.parentElement;
    if (!tab) return;
    const a = strip.current.getBoundingClientRect(), b = tab.getBoundingClientRect();
    if (b.left < a.left || b.width > a.width) strip.current.scrollLeft += b.left - a.left;
    else if (b.right > a.right) strip.current.scrollLeft += b.right - a.right;
  }, [activeId, plans.length]);
  return (
    <div ref={strip} className="flex items-center gap-1 overflow-x-auto min-w-0">
      {plans.map(p => {
        const current = p.id === activeId;
        return (
          <div key={p.id} className={`scenario-tab flex items-center gap-1.5 pl-2 pr-1 rounded-t border-b-2 transition-colors ${many ? "min-w-[10rem]" : "min-w-0"} ${current ? "bg-slate-100" : "hover:bg-slate-50"}`} style={{ borderColor: current ? p.color : "transparent" }}>
            <button type="button" onClick={() => onOpen(p.id)} aria-current={current ? "true" : undefined} data-plan-current={current || undefined}
              className={`flex items-center gap-1.5 pr-1 min-w-0 text-sm text-slate-900 ${current ? "font-semibold" : ""}`}><Dot color={p.color} /><span className="truncate max-w-[12rem]">{p.name}</span></button>
            {plans.length > 1 && <>
              <span className="text-[13px] text-slate-700 whitespace-nowrap num" data-plan-status><Status {...rateOf(p)} /></span>
              <button type="button" onClick={() => onRemove(p.id)} className="w-8 shrink-0 text-base text-slate-600 hover:text-red-700" aria-label={`${p.name} 삭제`}>×</button>
            </>}
          </div>
        );
      })}
    </div>
  );
}

function PlanPicker({ plans, activeId, rateOf, onOpen, onRemove }) {
  const { open, left, root, trigger, toggle, run } = usePopover(LIST_WIDTH);
  const active = plans.find(p => p.id === activeId);
  if (plans.length === 1) return <p tabIndex={-1} data-plan-current className="flex items-center gap-1.5 flex-1 min-w-0 min-h-[44px] text-sm font-semibold outline-none"><Dot color={active.color} /><span className="truncate">{active.name}</span></p>;
  return (
    <div ref={root} className="relative flex-1 min-w-0 max-w-md">
      <button ref={trigger} type="button" data-plan-current aria-expanded={open} aria-controls="plan-list" onClick={toggle}
        className="flex items-center gap-1.5 w-full px-2.5 text-left text-sm text-slate-900 border border-slate-400 rounded-md hover:bg-slate-50">
        <span className="sr-only">계획 고르기: </span><Dot color={active.color} /><b className="truncate font-semibold">{active.name}</b>
        <span className="text-[13px] text-slate-700 whitespace-nowrap num"><Status {...rateOf(active)} /></span>
        <span className="ml-auto pl-1 text-[13px] text-slate-700 whitespace-nowrap">계획 {plans.length}개 <span aria-hidden="true">▾</span></span>
      </button>
      {open && (
        <ul id="plan-list" aria-label="계획 목록" style={{ left, width: LIST_WIDTH }} className="absolute top-full mt-1 max-w-[calc(100vw-2rem)] max-h-[60vh] overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-lg p-1.5 space-y-0.5 z-20">
          {plans.map(p => (
            <li key={p.id} className={`scenario-tab flex items-center rounded-md ${p.id === activeId ? "bg-slate-100 font-semibold" : ""}`}>
              <button type="button" onClick={run(() => onOpen(p.id))} aria-current={p.id === activeId ? "true" : undefined} className="flex items-center gap-2 flex-1 min-w-0 pl-2.5 py-2 text-left text-sm text-slate-900">
                <Dot color={p.color} /><span className="truncate">{p.name}</span><span className="ml-auto text-[13px] text-slate-700 whitespace-nowrap num" data-plan-status><Status {...rateOf(p)} label /></span>
              </button>
              <button type="button" onClick={run(() => onRemove(p.id))} className="w-11 shrink-0 text-lg font-normal text-slate-600 hover:text-red-700" aria-label={`${p.name} 삭제`}>×</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
