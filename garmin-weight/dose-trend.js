/* 용량 구간별 측정 체중의 추세. 체중 페이지와 개인 대시보드가 같은 숫자를 쓰도록 계산은 여기에만 둔다.
   DOM을 쓰지 않고 다른 파일에도 기대지 않는다. 용량은 잠금을 푼 브라우저 안에서만 다룬다. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (root.window || root).GWDoseTrend = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const todo = () => null;
  return {
    SETTING_LINE: /^\s*(단계|펜)\s*[:：]/,
    doseText: todo, doseOf: todo, noteClicksOf: todo, fmtDose: todo,
    doseNotes: () => [],
    build: todo,
    headline: todo, periodText: todo,
    yScale: todo, bandLabels: () => [], labelSides: todo,
  };
});
