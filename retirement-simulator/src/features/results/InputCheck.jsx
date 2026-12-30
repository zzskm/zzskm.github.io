import React from "react";

const Fix = ({ problem, onFix, primary }) => (
  <button type="button" onClick={() => onFix(problem.field)}
    className={`shrink-0 px-3 rounded-md text-sm whitespace-nowrap ${primary ? "bg-slate-900 text-white font-medium hover:bg-slate-700" : "border border-slate-400 bg-white text-slate-900 hover:bg-slate-50"}`}>{problem.label} 고치기</button>
);

// 앞뒤가 안 맞아 계산할 수 없는 입력. 결과 대신 고칠 칸으로 안내한다
export function FixInput({ problems, onFix }) {
  return (
    <section aria-label="결론" className="rounded-xl border border-amber-300 bg-amber-50 p-4">
      <h2 className="text-xl sm:text-2xl font-bold text-slate-900 leading-snug" data-headline tabIndex={-1}><span aria-hidden="true">! </span>입력을 먼저 고쳐 주세요</h2>
      <p className="mt-1 text-sm text-slate-800">앞뒤가 맞지 않는 값이 있어 결과를 보여 주지 않습니다.</p>
      <ul className="mt-3 space-y-2">
        {problems.map(p => <li key={p.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-slate-900"><span className="min-w-0">{p.text}</span><Fix problem={p} onFix={onFix} primary /></li>)}
      </ul>
    </section>
  );
}

// 계산은 되지만 확인할 값
export function InputDoubts({ problems, onFix }) {
  if (!problems.length) return null;
  return (
    <ul aria-label="확인할 입력" className="rounded-xl border border-amber-300 bg-white px-4 py-3 space-y-2">
      {problems.map(p => (
        <li key={p.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-slate-900">
          <span className="min-w-0"><b aria-hidden="true" className="text-amber-700">! </b>{p.text}{p.kind === "doubt" && " 이대로면 결과가 실제보다 좋게 나옵니다."}</span><Fix problem={p} onFix={onFix} />
        </li>
      ))}
    </ul>
  );
}
