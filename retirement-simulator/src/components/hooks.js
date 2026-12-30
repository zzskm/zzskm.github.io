import React, { useState, useEffect, useRef } from "react";

function useDebugMode() {
  return typeof window !== 'undefined' && new URLSearchParams(window.location.search).get("debug") === "1";
}

// 뷰포트가 width(px) 미만인지. 640 = 모바일(차트 높이 등), 1024 = 입력/결과가 세로로 쌓이는 구간(탭 전환)
function useIsMobile(width = 640) {
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.innerWidth < width);
  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < width);
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, [width]);
  return isMobile;
}

// ============================================================
// UI: 편집 가능 슬라이더
// ============================================================

// ±버튼 장누름 연속 증감 헬퍼
function useHoldRepeat(action, { initialDelay = 500, intervalMs = 80 } = {}) {
  const timeoutRef = useRef(null);
  const intervalRef = useRef(null);
  const actionRef = useRef(action);
  useEffect(() => { actionRef.current = action; }, [action]);
  const stop = () => {
    if (timeoutRef.current) { clearTimeout(timeoutRef.current); timeoutRef.current = null; }
    if (intervalRef.current) { clearInterval(intervalRef.current); intervalRef.current = null; }
  };
  const start = () => {
    stop();
    actionRef.current();
    timeoutRef.current = setTimeout(() => {
      intervalRef.current = setInterval(() => actionRef.current(), intervalMs);
    }, initialDelay);
  };
  useEffect(() => stop, []);
  return { start, stop };
}


// 버튼 아래 뜨는 메뉴와 설명: 바깥을 누르거나, 초점이 바깥으로 가거나, Esc를 누르면 닫힌다. 화면 양쪽으로 잘리지 않게 왼쪽 끝을 맞춘다
function usePopover(width) {
  const [open, setOpen] = useState(false);
  const [left, setLeft] = useState(0);
  const root = useRef(null), trigger = useRef(null);
  const place = () => {
    const shown = Math.min(width, window.innerWidth - 32);
    setLeft(Math.min(0, window.innerWidth - 16 - shown - root.current.getBoundingClientRect().left));
  };
  useEffect(() => {
    if (!open) return;
    const outside = e => { if (!root.current?.contains(e.target)) setOpen(false); };
    const escape = e => { if (e.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", place);
    };
  }, [open]);
  const toggle = () => { place(); setOpen(v => !v); };
  const run = action => () => { action(); setOpen(false); trigger.current?.focus(); };
  return { open, left, root, trigger, toggle, run };
}


export { useDebugMode, useIsMobile, useHoldRepeat, usePopover };
