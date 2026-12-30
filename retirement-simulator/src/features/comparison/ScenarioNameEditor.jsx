import React, { useState, useRef } from "react";

// 이름을 고치는 칸. Enter를 누르거나 떠나면 바꾸고, Esc를 누르면 그대로 둔다. byKey: 키로 끝냈으니 초점이 갈 곳이 필요하다
function NameInput({ name, onDone, className }) {
  const key = useRef(null);
  return (
    <input autoFocus defaultValue={name} maxLength={40} aria-label="계획 이름"
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => onDone(key.current === "Escape" ? name : e.target.value, !!key.current)}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") { key.current = e.key; e.currentTarget.blur(); } }}
      className={`font-semibold text-slate-900 ${className}`} />
  );
}

function ScenarioNameEditor({ name, color, onRename }) {
  const [editing, setEditing] = useState(false);
  if (!editing) {
    return (
      <button type="button" onClick={() => setEditing(true)}
        aria-label={`계획 이름 바꾸기: ${name}`}
        className="flex items-center gap-2 max-w-full text-left text-sm font-semibold text-slate-900 hover:underline decoration-dotted">
        <span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: color }} /><span className="truncate">{name}</span> <span className="text-slate-600 text-[13px]" aria-hidden="true">✎</span>
      </button>
    );
  }
  return <NameInput name={name} onDone={(n) => { onRename(n); setEditing(false); }} className="text-sm border-b border-slate-400 focus:outline-none w-full bg-transparent" />;
}


export { ScenarioNameEditor, NameInput };
