import React from "react";

// 차트 색 안내. 같은 묶음의 항목을 한 줄에 모아 묶음 이름과 부호를 먼저 읽게 한다
export function ChartKey({ label, groups, color, children }) {
  return (
    <ul aria-label={label} className="mb-2 text-[13px] text-slate-700 space-y-1">
      {groups.filter(g => g.items.length > 0).map(({ title, items }) => (
        <li key={title} className="flex items-center gap-x-3 gap-y-1 flex-wrap"><b className="font-semibold text-slate-900">{title}</b>
          {items.map(([key, name]) => <span key={key} className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="w-3 h-3 rounded-sm" style={{ background: color[key] }} />{name}</span>)}
        </li>
      ))}
      {children}
    </ul>
  );
}
