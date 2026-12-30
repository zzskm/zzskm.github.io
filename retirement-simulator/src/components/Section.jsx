import { useContext, useEffect, useRef } from "react";
import { FieldContext } from "./NumericField.jsx";
import React from "react";

function Toggle({ label, value, onChange, hint }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="text-sm text-slate-700">{label}</div>
        {hint && <div className="text-[13px] text-slate-600 leading-snug">{hint}</div>}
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

// 기본 항목(children)은 늘 보이고, details에 넣은 항목만 '세부 설정'으로 접힌다. more는 안에 무엇이 있는지 알려 주는 짧은 글.
function Section({ title, children, details, more, forceOpen = false }) {
  const context = useContext(FieldContext);
  const detailsRef = useRef(null);
  // 접힌 곳에 고쳐야 할 값이 있으면 펼친다
  useEffect(() => { if (forceOpen && detailsRef.current) detailsRef.current.open = true; }, [forceOpen]);
  return (
    <section aria-label={title} className="pt-4 mt-4 border-t border-slate-200 first:mt-0 first:pt-0 first:border-t-0">
      <h3 className="text-base font-semibold text-slate-900 mb-2">{title}{context.examples?.includes(title) && <span className="ml-2 align-middle rounded bg-blue-50 px-1.5 py-0.5 text-[13px] font-normal text-blue-800">예시 값</span>}</h3>
      {children}
      <details ref={detailsRef} className="rounded-md border border-slate-200">
        <summary className="flex items-center gap-2 px-3 py-2.5 select-none text-[13px] text-slate-600">
          <span className="chev text-slate-600 text-[13px]" aria-hidden="true">▶</span>
          <span className="min-w-0"><b className="font-medium text-slate-800">세부 설정</b> {more}</span>
        </summary>
        <div className="px-3 pt-2 pb-1">
          {details}
          <div className="text-right"><button type="button" className="text-[13px] text-slate-600 underline" onClick={() => context.onResetSection?.(title)}>{title} 모두 기본값으로</button></div>
        </div>
      </details>
    </section>
  );
}

export { Toggle, Section };
