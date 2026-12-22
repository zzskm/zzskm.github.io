import React, { useEffect, useId, useRef } from "react";
import { usePopover } from "./hooks.js";

const WIDTH = 280;

// 말 옆의 ?. 누르면 설명이 열린다. 마우스를 올려야만 보이는 title은 휴대폰에서 볼 수 없어 쓰지 않는다
export function Help({ term, children }) {
  const { open, left, root, trigger, toggle } = usePopover(WIDTH);
  const id = useId(), note = useRef(null);
  // 화면 끝이나 아래쪽 탭 막대에 가리면 보일 만큼만 움직인다
  useEffect(() => { if (open) note.current?.scrollIntoView({ block: "nearest" }); }, [open]);
  return (
    <span ref={root} className="relative inline-block align-middle">
      <button ref={trigger} type="button" aria-label={`${term} 설명`} aria-expanded={open} aria-controls={id} onClick={toggle}
        className="w-11 -mx-2 -my-3 inline-flex items-center justify-center rounded-full">
        <span aria-hidden="true" className="w-5 h-5 inline-flex items-center justify-center rounded-full border border-slate-500 bg-white text-slate-700 text-[13px] font-semibold leading-none">?</span>
      </button>
      {open && <span ref={note} id={id} role="note" style={{ left, width: WIDTH }}
        className="absolute top-full mt-2 z-20 block scroll-mt-28 scroll-mb-24 max-w-[calc(100vw-2rem)] rounded-lg border border-slate-200 bg-white p-3 text-sm font-normal leading-relaxed text-slate-800 shadow-lg">{children}</span>}
    </span>
  );
}
