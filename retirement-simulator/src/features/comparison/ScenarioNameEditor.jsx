import React, { useState, useRef } from "react";

function ScenarioNameEditor({ name, color, onRename }) {
  const [editing, setEditing] = useState(false);
  const cancelled = useRef(false);
  if (!editing) {
    return (
      <button type="button" onClick={() => { cancelled.current = false; setEditing(true); }}
        aria-label={`시나리오 이름 바꾸기: ${name}`}
        className="flex items-center gap-2 max-w-full text-left text-sm font-semibold text-slate-900 hover:underline decoration-dotted">
        <span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: color }} /><span className="truncate">{name}</span> <span className="text-slate-600 text-[13px]" aria-hidden="true">✎</span>
      </button>
    );
  }
  return (
    <input autoFocus defaultValue={name} maxLength={20} aria-label="시나리오 이름"
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => { if (!cancelled.current) onRename(e.target.value); setEditing(false); }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        else if (e.key === "Escape") { cancelled.current = true; e.currentTarget.blur(); }
      }}
      className="text-sm font-semibold border-b border-slate-400 focus:outline-none w-full bg-transparent text-slate-900" />
  );
}


export { ScenarioNameEditor };
