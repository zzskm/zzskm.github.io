import React, { useRef } from "react";
import { usePopover } from "./hooks.js";

const MENU_WIDTH = 240;

// 자주 쓰지 않는 일: 백업 파일로 저장하고 불러오기. 좁은 화면에서는 머리글의 가정 버튼과, 입력 화면에 있는 이름 바꾸기도 여기에 있다
export function MoreMenu({ onExport, onImport, onAssumptions, onRename }) {
  const { open, left, root, trigger, toggle, run } = usePopover(MENU_WIDTH);
  const file = useRef(null);
  const item = "w-full text-left px-3 py-2 text-sm rounded-md text-slate-800 hover:bg-slate-100";
  return (
    <div ref={root} className="relative shrink-0">
      <button ref={trigger} type="button" aria-label="더보기" aria-expanded={open} aria-controls="more-menu" onClick={toggle}
        className="w-11 rounded-lg border border-slate-200 text-slate-700 text-base font-bold hover:bg-slate-50">⋯</button>
      <input ref={file} type="file" accept=".json,application/json" onChange={onImport} aria-label="백업 파일" className="hidden" />
      {open && (
        <div id="more-menu" role="group" aria-label="더보기 메뉴" style={{ left, width: MENU_WIDTH }} className="absolute top-full mt-1 bg-white border border-slate-200 rounded-lg shadow-lg p-1.5 z-20">
          <button type="button" className={`${item} sm:hidden`} onClick={run(onAssumptions)}>ⓘ 가정</button>
          <button type="button" className={`${item} lg:hidden`} onClick={() => { toggle(); onRename(); }}>계획 이름 바꾸기</button>
          <button type="button" className={item} onClick={run(onExport)}>백업 파일 내려받기</button>
          <button type="button" className={item} onClick={run(() => file.current.click())}>백업 파일 가져오기</button>
          <p className="px-3 py-2 text-sm leading-snug text-slate-600">계획은 이 브라우저에만 저장됩니다. 가져오면 지금 계획 옆에 추가됩니다.</p>
        </div>
      )}
    </div>
  );
}
