// garmin-weight 화면의 순수 함수(app.helpers.js): 날짜 글자, 차트의 예측 주 수, 가로축 눈금 (재검토 FE1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../garmin-weight/app.helpers.js', import.meta.url), 'utf8');
const context = vm.createContext({ window: {}, Date, Math, Number, String, Set, Map, Array, Object });
vm.runInContext(SOURCE, context);
const helpers = context.window.GWAppHelpers;
const { dayNumber, dayIso, forecastWeeks, dateTicks, tickLabel, fmtDate, fmtDateShort } = helpers;

const iso = (ticks) => Array.from(ticks, (n) => dayIso(n));
const weekday = (n) => new Date(n * 86400000).getUTCDay(); // 1 = 월요일

test('예측은 보이는 과거의 절반까지만 그린다(차트 폭의 1/3 이하)', () => {
  assert.deepEqual([30, 60, 90, 168, 257, 2000].map(forecastWeeks), [2, 4, 6, 12, 12, 12]);
  for (const past of [14, 20, 30, 45, 60, 100, 167, 168, 400]) {
    const forecastDays = forecastWeeks(past) * 7;
    assert.ok(forecastDays / (past + forecastDays) <= 1 / 3 + 1e-9, `past ${past}: ${forecastDays} days of forecast`);
  }
  // 이력이 2주에 못 미쳐도 1주는 그린다. 과거 길이를 모르면 전부 그린다.
  assert.deepEqual([0, 5, 13].map(forecastWeeks), [1, 1, 1]);
  assert.equal(forecastWeeks(NaN), 12);
});

test('눈금은 월요일이나 1일에 놓인다', () => {
  const from = dayNumber('2026-09-26');
  const weekly = dateTicks(from, dayNumber('2026-12-23'), 14);
  assert.deepEqual(iso(weekly).slice(0, 3), ['2026-09-28', '2026-10-05', '2026-10-12']);
  assert.ok(weekly.every((n) => weekday(n) === 1));
  assert.equal(weekly.length, 13);

  // 자리가 모자라면 2주, 달, 두 달, 분기 순으로 성기게 한다.
  const fortnightly = dateTicks(from, dayNumber('2026-12-23'), 8);
  assert.deepEqual(iso(fortnightly), ['2026-09-28', '2026-10-12', '2026-10-26', '2026-11-09', '2026-11-23', '2026-12-07', '2026-12-21']);
  assert.deepEqual(iso(dateTicks(from, dayNumber('2026-12-23'), 4)), ['2026-10-01', '2026-11-01', '2026-12-01']);
  assert.deepEqual(iso(dateTicks(dayNumber('2026-03-13'), dayNumber('2027-02-17'), 6)),
    ['2026-05-01', '2026-07-01', '2026-09-01', '2026-11-01', '2027-01-01']);
  assert.deepEqual(iso(dateTicks(dayNumber('2026-03-13'), dayNumber('2027-02-17'), 4)),
    ['2026-04-01', '2026-07-01', '2026-10-01', '2027-01-01']);
});

test('2주 간격 눈금은 보기 범위를 바꿔도 같은 월요일에 놓인다', () => {
  const a = iso(dateTicks(dayNumber('2026-09-26'), dayNumber('2026-12-23'), 8));
  const b = iso(dateTicks(dayNumber('2026-10-20'), dayNumber('2026-12-23'), 8));
  assert.ok(b.every((day) => a.includes(day)), `${b} within ${a}`);
});

test('짧은 범위와 긴 범위에서도 눈금이 나온다', () => {
  const short = dateTicks(dayNumber('2026-11-20'), dayNumber('2026-11-27'), 10);
  assert.deepEqual(iso(short), ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27']);
  assert.deepEqual(iso(dateTicks(dayNumber('2026-11-20'), dayNumber('2026-11-27'), 3)), ['2026-11-23']);
  const decade = dateTicks(dayNumber('2020-06-01'), dayNumber('2031-06-01'), 5);
  assert.ok(decade.length >= 2 && decade.length <= 5, `${decade.length} ticks`);
  assert.ok(iso(decade).every((day) => day.endsWith('-01-01')));
  assert.deepEqual(Array.from(dateTicks(10, 5, 8)), []);
  // 눈금 수는 한도를 넘지 않는다.
  for (const limit of [2, 3, 5, 8, 14]) {
    for (const days of [10, 44, 88, 341, 800, 3000]) {
      const ticks = dateTicks(dayNumber('2026-03-13'), dayNumber('2026-03-13') + days, limit);
      assert.ok(ticks.length >= 1 && ticks.length <= limit, `${days} days, limit ${limit}: ${ticks.length}`);
    }
  }
});

test('해가 바뀌는 눈금에 연도를 적는다', () => {
  const dec = dayNumber('2026-12-01');
  const jan = dayNumber('2027-01-01');
  const feb = dayNumber('2027-02-01');
  // 한 해 안의 축: 연도가 없다.
  assert.equal(tickLabel(dec, null, false), '12/1');
  // 두 해에 걸친 축: 첫 눈금과 해가 바뀐 눈금에만 연도가 붙는다(둘째 줄).
  assert.deepEqual(Array.from(tickLabel(dec, null, true)), ['12/1', '2026']);
  assert.deepEqual(Array.from(tickLabel(jan, dec, true)), ['1/1', '2027']);
  assert.equal(tickLabel(feb, jan, true), '2/1');
});

test('기준일과 해가 다른 날짜에는 연도를 붙인다', () => {
  // 460일 뒤의 도달일이 "2/28"로만 나오던 경우다.
  assert.equal(fmtDateShort('2028-02-28', '2026-11-25'), '2028/2/28');
  assert.equal(fmtDateShort('2026-12-20', '2026-11-25'), '12/20');
  assert.equal(fmtDateShort('2026-12-20'), '12/20');
  assert.equal(fmtDate('2025-12-30', '2026-11-25'), '2025년 12월 30일');
  assert.equal(fmtDate('2026-11-24', '2026-11-25'), '11월 24일');
  assert.equal(fmtDate('2026-11-24'), '11월 24일');
  assert.equal(fmtDate(null, '2026-11-25'), '–');
});

// ---------- 주간 감량률 (2026-12-03) ----------
const { weeklyRate, weekState, weeklyLosses, weighInsPerWeek, WEEKLY_RULES } = helpers;
const day0 = Date.UTC(2030, 0, 1);
const isoOf = (i) => new Date(day0 + i * 86400000).toISOString().slice(0, 10);
// days일 동안의 요약. trend(i)는 그날의 추세값이고 measured(i)가 참인 날만 측정이 있다.
function summaryOf(days, trend, measured = () => true) {
  const daily = [];
  const ewma = [];
  for (let i = 0; i < days; i += 1) {
    daily.push({ date: isoOf(i), valueKg: measured(i) ? trend(i) : null });
    ewma.push({ date: isoOf(i), valueKg: trend(i) });
  }
  return { series: { daily, ewma } };
}
const plainOf = (value) => JSON.parse(JSON.stringify(value));

test('주간 감량률 기준은 사용자가 정한 값이다', () => {
  assert.deepEqual(plainOf(WEEKLY_RULES), { fastPct: 1, plateauPct: 0.25, plateauWeeks: 3, minWeighInsPerWeek: 3 });
});

test('한 주의 상태: 빠름, 적정, 정체 수준, 증가, 측정 부족', () => {
  assert.deepEqual([1.01, 1.0, 0.25, 0.2499, 0, -0.2499, -0.25, -1].map((pct) => weekState(pct, 3)),
    ['fast', 'ok', 'ok', 'flat', 'flat', 'flat', 'gain', 'gain']);
  assert.equal(weekState(0.5, 2), 'unknown');
  assert.equal(weekState(null, 7), 'unknown');
});

test('주마다 추세의 7일 변화를 체중 대비 %로 센다. 가장 최근 주가 먼저다', () => {
  // 주 0.5%씩 줄어든다.
  const summary = summaryOf(40, (i) => 90 * Math.pow(1 - 0.005, i / 7));
  const rate = plainOf(weeklyRate(summary, 4));
  assert.equal(rate.weeks.length, 4);
  rate.weeks.forEach((week) => assert.ok(Math.abs(week.lossPct - 0.5) < 1e-6, String(week.lossPct)));
  assert.deepEqual(rate.weeks.map((week) => [week.from, week.to, week.weighIns, week.state]),
    [[isoOf(33), isoOf(39), 7, 'ok'], [isoOf(26), isoOf(32), 7, 'ok'], [isoOf(19), isoOf(25), 7, 'ok'], [isoOf(12), isoOf(18), 7, 'ok']]);
  assert.ok(Math.abs(rate.weeks[0].changeKg - (summary.series.ewma[39].valueKg - summary.series.ewma[32].valueKg)) < 1e-9);
  assert.deepEqual([rate.plateau, rate.tooFast, rate.measuredEnough], [false, false, true]);
  // 같은 계산을 비공개 기록의 용량 분석이 쓴다.
  const end = dayNumber(isoOf(39));
  assert.deepEqual(plainOf(weeklyLosses(summary.series.ewma, end, 3)), rate.weeks.slice(0, 3).map((week) => week.lossPct));
  assert.deepEqual(plainOf(weighInsPerWeek(summary.series.daily, end, 3)), [7, 7, 7]);
});

test('0.25% 미만이 3주 이어지면 정체, 최근 주가 1%를 넘으면 빠름', () => {
  const flat = plainOf(weeklyRate(summaryOf(40, (i) => 90 - 0.01 * i), 4));
  assert.deepEqual([flat.plateau, flat.tooFast], [true, false]);
  assert.deepEqual(flat.weeks.map((week) => week.state), ['flat', 'flat', 'flat', 'flat']);
  // 늘어나는 주도 0.25% 미만이므로 정체에 든다.
  const gaining = plainOf(weeklyRate(summaryOf(40, (i) => 90 * Math.pow(1.004, i / 7)), 4));
  assert.deepEqual([gaining.plateau, gaining.weeks[0].state], [true, 'gain']);
  const fast = plainOf(weeklyRate(summaryOf(40, (i) => 90 * Math.pow(1 - 0.012, i / 7)), 4));
  assert.deepEqual([fast.plateau, fast.tooFast, fast.weeks[0].state], [false, true, 'fast']);
});

test('측정이 주 3회에 못 미치는 주가 있으면 정체를 판단하지 않는다', () => {
  // 마지막 7일은 한 번도 재지 않았다. 추세는 그 전 값에 머문다.
  const trend = (i) => 90 - 0.2 * Math.min(i, 32);
  const rate = plainOf(weeklyRate(summaryOf(40, trend, (i) => i <= 32), 4));
  assert.deepEqual([rate.plateau, rate.measuredEnough, rate.tooFast], [null, false, false]);
  assert.deepEqual([rate.weeks[0].weighIns, rate.weeks[0].state, rate.weeks[1].state], [0, 'unknown', 'fast']);
  // 넷째 주만 모자라면 판정에는 영향이 없다(판정은 최근 3주).
  const older = plainOf(weeklyRate(summaryOf(40, (i) => 90 - 0.01 * i, (i) => i > 18), 4));
  assert.deepEqual([older.plateau, older.weeks[3].state], [true, 'unknown']);
  assert.equal(weeklyRate({ series: { daily: [], ewma: [] } }), null);
});

test('sliceByRange는 기준 끝 날짜를 주면 성긴 계열도 체중 기간에 맞춰 자른다', () => {
  const { sliceByRange } = helpers;
  const muscle = [
    { date: '2030-01-01', valueKg: 48.0 },
    { date: '2030-01-15', valueKg: 47.8 },
    { date: '2030-02-01', valueKg: 47.5 },
    { date: '2030-02-10', valueKg: 47.4 },
  ];
  // daily의 마지막 날이 2030-02-20이면 30일 창은 2030-01-21~2030-02-20이다.
  // 끝 날짜를 안 주면 muscle의 마지막 날(2/10) 기준이라 1/15까지 들어와 X축이 왼쪽으로 늘어난다.
  assert.deepEqual(
    plainOf(sliceByRange(muscle, 30, '2030-02-20')).map((p) => p.date),
    ['2030-02-01', '2030-02-10'],
  );
  assert.deepEqual(
    plainOf(sliceByRange(muscle, 30)).map((p) => p.date),
    ['2030-01-15', '2030-02-01', '2030-02-10'],
  );
  assert.deepEqual(
    plainOf(sliceByRange(muscle, 'all', '2030-02-20')).map((p) => p.date),
    ['2030-01-01', '2030-01-15', '2030-02-01', '2030-02-10'],
  );
});
