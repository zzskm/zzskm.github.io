// 금액은 모두 만원 단위로 저장한다. 1억원부터는 억원으로 줄여 쓴다.
// 음수에는 하이픈이 아니라 빼기 기호를 쓴다
const signed = (n, text) => (n < 0 ? "−" : "") + text(Math.abs(n));
function short(v) {
  return signed(Math.round(v) || 0, n => n >= 10000 ? `${(n / 10000).toFixed(1).replace(/\.0$/, "")}억` : `${n.toLocaleString()}만`);   // -0도 0으로
}
const missing = v => v == null || isNaN(v);
// 글과 표: 2.5억원, 350만원
function fmt만원(v) { return missing(v) ? "—" : `${short(v)}원`; }
function fmt월만원(v) { return missing(v) ? "—" : `월 ${short(v)}원`; }
// 그래프 축처럼 좁은 곳: 2.5억, 350만
function fmt축(v) { return missing(v) ? "—" : Math.round(v) === 0 ? "0" : short(v); }

// 줄이지 않은 만원: −1,234만원
const fmt그대로 = v => `${signed(Math.round(v) || 0, n => n.toLocaleString())}만원`;
// 2018년처럼 해를 가리키면 쉼표를 찍지 않는다
const digits = (v, unit) => unit === "년" ? String(v) : v.toLocaleString();
// 입력 칸의 값을 단위와 함께: 60세, 2,000만원, 월 200만원, 1.5배
const withUnit = (v, unit = "") => unit === "만원" ? fmt그대로(v) : unit === "만원/월" ? `월 ${fmt그대로(v)}` : `${digits(v, unit)}${unit === "×" ? "배" : unit}`;
// 어림잡아 10% 단위로: 약 70%
const about = ratio => `약 ${Math.round(ratio * 10) * 10}%`;

export { fmt만원, fmt월만원, fmt축, fmt그대로, digits, withUnit, about };
