import React, { useLayoutEffect, useRef } from "react";

// 앞선 결과를 남겨 둔 채 다시 계산하고 있다는 표시. 테두리에 걸쳐 놓아 내용이 밀리지 않는다. 부모는 relative여야 한다
export const BusyBadge = () => (
  <span data-recalculating className="absolute -top-3.5 right-4 z-[1] rounded-full bg-slate-700 px-2.5 py-0.5 text-[13px] leading-5 text-white">다시 계산하는 중…</span>
);

// 다른 계획을 열어 내용이 잠시 비어도 높이를 지킨다. 마지막으로 보인 높이를 비어 있는 동안 쓴다
export function useKeptHeight(ready) {
  const box = useRef(null), height = useRef(0);
  useLayoutEffect(() => { if (ready && box.current) height.current = box.current.offsetHeight; });
  return [box, ready || !height.current ? undefined : { minHeight: height.current }];
}
