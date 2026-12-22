// 금액은 모두 만원 단위로 저장한다. 1억원부터는 억원으로 줄여 쓴다.
function short(v) {
  const n = Math.round(v) || 0;   // -0도 0으로
  return Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1).replace(/\.0$/, "")}억` : `${n.toLocaleString()}만`;
}
const missing = v => v == null || isNaN(v);
// 글과 표: 2.5억원, 350만원
function fmt만원(v) { return missing(v) ? "—" : `${short(v)}원`; }
function fmt월만원(v) { return missing(v) ? "—" : `월 ${short(v)}원`; }
// 그래프 축처럼 좁은 곳: 2.5억, 350만
function fmt축(v) { return missing(v) ? "—" : Math.round(v) === 0 ? "0" : short(v); }

export { fmt만원, fmt월만원, fmt축 };
