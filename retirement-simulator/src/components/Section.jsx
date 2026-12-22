import { useContext, useEffect, useRef } from "react";
import { FieldContext } from "./NumericField.jsx";
import React from "react";

function Toggle({ label, value, onChange, hint }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="text-xs text-slate-700">{label}</div>
        {hint && <div className="text-[11px] text-slate-500 leading-snug">{hint}</div>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={!!value}
        aria-label={label}
        onClick={() => onChange(!value)}
        className="w-11 h-11 shrink-0 flex items-center justify-center rounded-lg"
      >
        {/* 누르는 영역은 44px, 보이는 모양은 40×24 */}
        <span data-toggle-track className={`relative block w-10 h-6 rounded-full transition ${value ? 'bg-slate-900' : 'bg-slate-300'}`}>
          <span className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-all ${value ? 'left-5' : 'left-1'}`} />
        </span>
      </button>
    </div>
  );
}

function Section({ title, summary, defaultOpen, children }) {
  const context = useContext(FieldContext);
  const detailsRef = useRef(null);
  useEffect(() => { if (detailsRef.current) detailsRef.current.open = !!defaultOpen; }, []);
  return (
    <details ref={detailsRef} className="mb-2 border-b border-slate-100 last:border-b-0">
      <summary className="flex items-center justify-between py-2 select-none">
        <div className="flex items-center gap-1.5">
          <span className="chev text-slate-400 text-xs">▶</span>
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">{title}</span>
        </div>
        {summary && <span className="text-[11px] text-slate-500 num">{summary}</span>}
      </summary>
      <div className="pt-1 pb-3">{context.onResetSection && <div className="text-right mb-2"><button type="button" className="text-xs text-slate-500 underline" onClick={() => context.onResetSection(title)}>{title} 기본값 복원</button></div>}{children}</div>
    </details>
  );
}

export { Toggle, Section };
