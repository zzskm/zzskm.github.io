import React, { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

const UNDO_TIME = 60000, ACTION_TIME = 15000;
const readingTime = text => Math.max(6000, text.length * 130);

// 어디를 보고 있든 보이는 알림. 화면 맨 아래, 좁은 화면에서는 결과/입력 막대 바로 위에 뜬다.
// notice: { text, error, stays, action: { label, run }, undo }. 실패(error)와 stays는 닫을 때까지 남고, 나머지는 시간이 지나면 사라진다.
// 마우스를 올리거나 초점이 있는 동안은 시간을 재지 않는다
export function Notice({ notice, onClose }) {
  const [held, setHeld] = useState(false);
  const box = useRef(null), before = useRef(null);
  useEffect(() => {
    setHeld(false);
    const at = document.activeElement;
    if (notice && at !== document.body && !box.current.contains(at)) before.current = at;
  }, [notice]);
  // 알림의 단추는 누르면 알림과 함께 없어진다. 키보드로 눌렀으면(detail 0) 알림이 뜰 때 있던 곳으로 돌려보낸다.
  // 그곳이 없어졌거나 접힌 곳에 가려 초점을 받지 못하면 지금 계획의 이름으로 간다
  const press = run => e => {
    flushSync(run);
    if (e.detail > 0 || document.activeElement !== document.body) return;
    before.current?.focus();
    if (document.activeElement === document.body) document.querySelector("[data-plan-current]")?.focus();
  };
  useEffect(() => {
    if (!notice || notice.error || notice.stays || held) return;
    const timer = setTimeout(onClose, notice.undo ? UNDO_TIME : notice.action ? ACTION_TIME : readingTime(notice.text));
    return () => clearTimeout(timer);
  }, [notice, held]);
  const error = !!notice?.error;
  // 읽어 주는 자리(status, alert)는 비어 있어도 늘 둔다. 글과 함께 새로 생기면 화면 읽기 프로그램이 놓칠 수 있다
  return (
    <div ref={box} data-notice={notice ? (error ? "error" : "info") : undefined}
      onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}
      className={notice ? `pointer-events-auto mx-auto mb-3 w-[calc(100%-2rem)] sm:w-fit sm:max-w-2xl flex items-center gap-1 rounded-xl pl-4 pr-1 text-sm text-white shadow-lg break-keep ${error ? "bg-red-700" : "bg-slate-900"}` : ""}>
      <p role="status" className={notice && !error ? "flex-1 py-2.5" : ""}>{!error && notice?.text}</p>
      <p role="alert" className={error ? "flex-1 py-2.5" : ""}>{error && notice.text}</p>
      {notice?.action && <button type="button" onClick={press(notice.action.run)} className="shrink-0 px-3 font-semibold underline underline-offset-4 focus-visible:outline-white">{notice.action.label}</button>}
      {notice && <button type="button" onClick={press(onClose)} aria-label="알림 닫기" className="shrink-0 w-11 text-lg leading-none focus-visible:outline-white">×</button>}
    </div>
  );
}
