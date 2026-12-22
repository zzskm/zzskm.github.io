import React, { useEffect, useRef, useState } from "react";
import { SCENARIO_COLORS } from "../../model/defaults.js";
import { isAlreadyRetired } from "../../model/effectiveInput.js";
import { availableExplorePresets } from "./presets.js";

const MENU_WIDTH = 288;

// 탭 옆의 +. 여기와 '조정해 보기'에서만 비교 계획을 만든다
export function CompareMenu({ input, scenarios, nextRetireAge, activePresetId, onAddRetirement, onCopy, onPreset, onClearPreset }) {
  const [open, setOpen] = useState(false);
  const root = useRef(null), trigger = useRef(null);
  useEffect(() => {
    if (!open) return;
    const outside = e => { if (!root.current?.contains(e.target)) setOpen(false); };
    const escape = e => { if (e.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  // 버튼이 화면 어디에 있든 메뉴가 양쪽으로 잘리지 않게 왼쪽 끝을 맞춘다
  const [left, setLeft] = useState(0);
  const toggle = () => {
    const width = Math.min(MENU_WIDTH, window.innerWidth - 32);
    setLeft(Math.min(0, window.innerWidth - 16 - width - root.current.getBoundingClientRect().left));
    setOpen(v => !v);
  };
  const run = action => () => { action(); setOpen(false); trigger.current?.focus(); };
  const limit = SCENARIO_COLORS.length;
  const full = scenarios.length >= limit;
  // 묶음 비교는 앞서 만든 묶음을 바꿔 넣으므로, 직접 만든 계획만 센다
  const roomForPreset = scenarios.filter(s => !s.origin?.startsWith("preset:")).length < limit;
  const item = "w-full text-left px-3 py-2 text-sm rounded-md text-slate-800 hover:bg-slate-100 disabled:text-slate-400 disabled:hover:bg-transparent";
  return (
    <div ref={root} className="relative shrink-0">
      <button ref={trigger} type="button" aria-expanded={open} aria-controls="compare-menu" onClick={toggle}
        className="text-[13px] px-2.5 text-slate-700 border border-dashed border-slate-400 hover:border-slate-600 rounded-md ml-1">+ 비교</button>
      {open && (
        <div id="compare-menu" role="group" aria-label="비교 계획 만들기" style={{ left, width: MENU_WIDTH }} className="absolute top-full mt-1 max-w-[calc(100vw-2rem)] max-h-[60vh] overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-lg p-1.5 z-20">
          {full && <p className="px-3 py-2 text-[13px] text-slate-600">계획은 {limit}개까지 비교할 수 있습니다. 하나를 지우면 더 만들 수 있습니다.</p>}
          {!isAlreadyRetired(input) && nextRetireAge !== null && <button type="button" disabled={full} className={item} onClick={run(onAddRetirement)}>퇴직 {nextRetireAge}세 계획</button>}
          <button type="button" disabled={full} className={item} onClick={run(onCopy)}>지금 계획 복사해서 고치기</button>
          <p className="px-3 pt-2 pb-1 text-[13px] text-slate-600 border-t border-slate-100 mt-1">한 번에 여러 개 비교</p>
          {availableExplorePresets(input).map(p => (
            <button key={p.id} type="button" disabled={!roomForPreset} className={item} onClick={run(() => onPreset(p))}>
              {p.label}<span className="block text-[13px] text-slate-600">{p.description}</span>
            </button>
          ))}
          {activePresetId && <button type="button" className={item} onClick={run(onClearPreset)}>묶음 비교 지우기</button>}
        </div>
      )}
    </div>
  );
}
