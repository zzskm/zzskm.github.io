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

// ---------- Clean Light 순수 헬퍼 (Step 1 + Step 2) ----------
const { weeklyAverages, computeBmi, milestoneInsight, bodyCompositionBreakdown } = helpers;

test('weeklyAverages는 ISO 주(월~일) 단위로 묶고 기본 8주 제한과 기간 필터를 따른다', () => {
  assert.deepEqual(plainOf(weeklyAverages([])), []);
  // 2030-01-07(월)부터 10주간 매일 측정(주마다 0.5kg 감소, 수요일은 결측)
  const startMs = Date.UTC(2030, 0, 7);
  const daily = [];
  for (let w = 0; w < 10; w += 1) {
    for (let d = 0; d < 7; d += 1) {
      const isoDate = new Date(startMs + (w * 7 + d) * 86400000).toISOString().slice(0, 10);
      daily.push({ date: isoDate, valueKg: d === 2 ? null : 90.0 - w * 0.5 });
    }
  }
  const defaultEight = plainOf(weeklyAverages(daily));
  assert.equal(defaultEight.length, 8);
  assert.equal(defaultEight[0].weekStart, '2030-01-21');
  assert.equal(defaultEight[0].avgKg, 89.0);
  assert.equal(defaultEight[0].count, 6);
  assert.equal(defaultEight[0].deltaPrevKg, null);
  assert.equal(defaultEight[0].isCurrent, false);
  assert.equal(defaultEight[7].weekStart, '2030-03-11');
  assert.equal(defaultEight[7].avgKg, 85.5);
  assert.equal(defaultEight[7].deltaPrevKg, -0.5);
  assert.equal(defaultEight[7].isCurrent, true);

  const allWeeks = plainOf(weeklyAverages(daily, 'all'));
  assert.equal(allWeeks.length, 10);
  assert.equal(allWeeks[0].weekStart, '2030-01-07');

  const thirty = plainOf(weeklyAverages(daily, 30));
  assert.ok(thirty.length >= 4 && thirty.length <= 6, `unexpected 30d week count: ${thirty.length}`);
  assert.equal(thirty[thirty.length - 1].isCurrent, true);
});

test('computeBmi는 BMI와 구간 라벨을 계산하고 잘못된 입력에는 null을 돌려준다', () => {
  assert.equal(computeBmi(null, 175), null);
  assert.equal(computeBmi(80, 0), null);
  assert.equal(computeBmi(-70, 175), null);
  assert.deepEqual(plainOf(computeBmi(55, 175)), { bmi: 18.0, label: '저체중' });
  assert.deepEqual(plainOf(computeBmi(65, 175)), { bmi: 21.2, label: '정상' });
  assert.deepEqual(plainOf(computeBmi(73, 175)), { bmi: 23.8, label: '과체중' });
  assert.deepEqual(plainOf(computeBmi(82, 175)), { bmi: 26.8, label: '비만 1단계' });
  assert.deepEqual(plainOf(computeBmi(95, 175)), { bmi: 31.0, label: '비만 2단계 이상' });
});

test('milestoneInsight는 3/5/10/15/20% 마일스톤과 초기·유지 구간을 판정한다', () => {
  assert.equal(milestoneInsight(null, 80), null);
  assert.equal(milestoneInsight(0, 80), null);

  for (const [currentKg, expectedPct, nextPct] of [
    [97.0, 3, 5],
    [95.0, 5, 10],
    [90.0, 10, 15],
    [85.0, 15, 20],
    [80.0, 20, null],
  ]) {
    const m = plainOf(milestoneInsight(100, currentKg));
    assert.equal(m.milestonePct, expectedPct);
    assert.equal(m.nextMilestonePct, nextPct);
    assert.equal(m.lostKg, 100 - currentKg);
    assert.ok(!/CDC|WHO/i.test(`${m.headline} ${m.detail}`), 'no unsourced guideline claims');
  }

  const early = plainOf(milestoneInsight(100, 98.5));
  assert.equal(early.milestonePct, 0);
  assert.equal(early.nextMilestonePct, 3);
  assert.match(early.headline, /1\.5% 감량 중/);
  assert.match(early.detail, /1\.5 kg 남았습니다/);

  const flat = plainOf(milestoneInsight(100, 100.2));
  assert.equal(flat.milestonePct, 0);
  assert.equal(flat.headline, '시작 체중과 비슷합니다');
});

test('bodyCompositionBreakdown은 3단계 판정, 근육 비중 경보(muscleGuard), 0.5kg 미만 중립을 구분한다', () => {
  // 1) 지방 위주 감량 (>=75%): good, muscleGuard=false
  const good = plainOf(bodyCompositionBreakdown({
    ewma: [
      { date: '2030-01-01', valueKg: 90.0 },
      { date: '2030-02-01', valueKg: 86.0 },
    ],
    bodyComposition: [
      { date: '2030-01-01', bodyFatKg: 30.0, muscleMassKg: 35.0, estimated: false },
      { date: '2030-01-15', bodyFatKg: 28.4, muscleMassKg: 35.0, estimated: true },
      { date: '2030-02-01', bodyFatKg: 26.8, muscleMassKg: 34.8, estimated: false },
    ],
  }, 'all'));
  assert.equal(good.status, 'ok');
  assert.equal(good.totalLossKg, 4.0);
  assert.equal(good.fatSharePct, 80);
  assert.equal(good.muscleSharePct, 5);
  assert.equal(good.tone, 'good');
  assert.equal(good.muscleGuard, false);
  assert.equal(good.hasEstimated, true);
  assert.equal(good.verdict, '지방 위주로 잘 빠지고 있습니다.');

  // 2) 양호 구간 (60~74%): ok, muscleGuard=false
  const ok = plainOf(bodyCompositionBreakdown({
    ewma: [
      { date: '2030-01-01', valueKg: 90.0 },
      { date: '2030-02-01', valueKg: 86.0 },
    ],
    bodyComposition: [
      { date: '2030-01-01', bodyFatKg: 30.0, muscleMassKg: 35.0, estimated: false },
      { date: '2030-01-15', bodyFatKg: 28.6, muscleMassKg: 35.0, estimated: false },
      { date: '2030-02-01', bodyFatKg: 27.4, muscleMassKg: 34.4, estimated: false },
    ],
  }, 'all'));
  assert.equal(ok.status, 'ok');
  assert.equal(ok.fatSharePct, 65);
  assert.equal(ok.muscleSharePct, 15);
  assert.equal(ok.tone, 'ok');
  assert.equal(ok.muscleGuard, false);
  assert.equal(ok.verdict, '전반적으로 좋습니다. 단백질과 근력 운동을 챙겨 주세요.');

  // 3) 근육 감량 비중 > 25%: warn, muscleGuard=true
  const highMuscleLoss = plainOf(bodyCompositionBreakdown({
    ewma: [
      { date: '2030-01-01', valueKg: 90.0 },
      { date: '2030-02-01', valueKg: 86.0 },
    ],
    bodyComposition: [
      { date: '2030-01-01', bodyFatKg: 30.0, muscleMassKg: 35.0, estimated: false },
      { date: '2030-02-01', bodyFatKg: 27.6, muscleMassKg: 33.8, estimated: false },
    ],
  }, 'all'));
  assert.equal(highMuscleLoss.status, 'ok');
  assert.equal(highMuscleLoss.muscleSharePct, 30);
  assert.equal(highMuscleLoss.tone, 'warn');
  assert.equal(highMuscleLoss.muscleGuard, true);
  assert.equal(highMuscleLoss.verdict, '빠진 체중에서 근육이 차지하는 비중이 높습니다. 최근 활동량과 단백질 섭취를 점검해 보세요.');

  // 5) 총 감량 < 0.5kg 중립 케이스
  const smallLoss = plainOf(bodyCompositionBreakdown({
    ewma: [
      { date: '2030-01-01', valueKg: 90.0 },
      { date: '2030-01-10', valueKg: 89.7 },
    ],
    bodyComposition: [
      { date: '2030-01-01', bodyFatKg: 30.0, muscleMassKg: 35.0, estimated: false },
      { date: '2030-01-10', bodyFatKg: 29.8, muscleMassKg: 35.0, estimated: false },
    ],
  }, 'all'));
  assert.equal(smallLoss.status, 'insufficient');
  assert.equal(smallLoss.tone, 'neutral');
  assert.equal(smallLoss.muscleGuard, false);
  assert.equal(smallLoss.verdict, '0.5 kg 이상 빠지면 구성을 나눠 보여 드립니다.');
});

test('finiteNumber는 null/빈문자열/boolean을 0으로 오인하지 않는다', () => {
  const { finiteNumber } = helpers;
  assert.equal(finiteNumber(null), null);
  assert.equal(finiteNumber(undefined), null);
  assert.equal(finiteNumber(''), null);
  assert.equal(finiteNumber(false), null);
  assert.equal(finiteNumber(true), null);
  assert.equal(finiteNumber('72.0'), 72);
  assert.equal(finiteNumber(0), 0);
});

test('weeklyAverages는 기간 컷오프가 주 중간에 걸려도 첫 주의 전체 요일 평균을 보존한다', () => {
  // 2030-01-07(월)~2030-02-17(일): 1주차(01-14 월~일)는 월~수 90kg, 목~일 80kg -> 완전 주 평균 84.29kg
  const daily = [];
  const base = Date.UTC(2030, 0, 14);
  for (let i = 0; i < 35; i += 1) {
    const isoDate = new Date(base + i * 86400000).toISOString().slice(0, 10);
    const val = i < 3 ? 90.0 : (i < 7 ? 80.0 : 82.0);
    daily.push({ date: isoDate, valueKg: val });
  }
  // 30일 컷오프는 2030-01-18(금)이지만 해당 ISO 주(2030-01-14~01-20)의 월~수 값도 모두 포함해야 한다.
  const weeks = plainOf(weeklyAverages(daily, 30));
  assert.equal(weeks[0].weekStart, '2030-01-14');
  assert.equal(weeks[0].count, 7);
  assert.equal(weeks[0].avgKg, Math.round(((90 * 3 + 80 * 4) / 7) * 100) / 100);
});

test('milestoneLadder와 milestoneInsight는 171cm · 85→78→72kg 목표 사다리를 정확히 생성·판정한다', () => {
  const { milestoneLadder } = helpers;
  const opts = { targetKg: 72.0, checkpointKg: 78.0, heightCm: 171, extendedTargetKg: 68.0 };
  const ladder = plainOf(milestoneLadder(85.0, 72.0, opts));
  assert.deepEqual(
    ladder.map((s) => [s.weightKg, s.label]),
    [
      [80.8, '−5%'],
      [78.0, '중간 목표'],
      [76.5, '−10%'],
      [73.0, 'BMI 25 아래'],
      [72.0, '목표'],
    ],
  );

  // 시작 직후(83.5kg): 첫 마일스톤 80.8kg 안내
  const mEarly = plainOf(milestoneInsight(85.0, 83.5, opts));
  assert.equal(mEarly.tag, '다음 단계 목표');
  assert.equal(mEarly.nextStep.weightKg, 80.8);
  assert.equal(mEarly.nextStep.remainKg, 2.7);

  // 1차 목표 통과(77.5kg): 1차 목표 달성, 다음은 76.5kg(-10%)
  const mCp = plainOf(milestoneInsight(85.0, 77.5, opts));
  assert.equal(mCp.tag, '중간 목표 달성');
  assert.equal(mCp.nextStep.weightKg, 76.5);
  assert.deepEqual(mCp.steps.map((s) => s.achieved), [true, true, false, false, false]);

  // BMI 25 미만 진입(72.8kg): 비만 탈출, 다음은 72.0kg 메인 목표
  const mBmi = plainOf(milestoneInsight(85.0, 72.8, opts));
  assert.equal(mBmi.tag, 'BMI 25 아래');
  assert.equal(mBmi.nextStep.weightKg, 72.0);

  // 메인 목표 달성(71.8kg): 2차 확장 목표(68.0kg) 안내 포함
  const mGoal = plainOf(milestoneInsight(85.0, 71.8, opts));
  assert.equal(mGoal.tag, '목표 달성');
  assert.equal(mGoal.nextStep, null);
  assert.match(mGoal.detail, /68\.0 kg/);

  // 근접 마일스톤(0.35kg 이내)은 우선순위 높은 항목(1차 목표 > -10%)으로 병합
  const overlap = plainOf(milestoneLadder(85.0, 72.0, { checkpointKg: 76.6, heightCm: 171 }));
  assert.equal(overlap.filter((s) => Math.abs(s.weightKg - 76.6) <= 0.35).length, 1);
  assert.equal(overlap.find((s) => Math.abs(s.weightKg - 76.6) <= 0.35).label, '중간 목표');
});

// ---------- 인바디 기반 체성분 보정 (2026-12-18) ----------
const { calibrateBodyComposition, summarizeBodyComposition } = helpers;

test('calibrateBodyComposition은 인바디가 없으면 미보정 상태로 원본을 돌려준다', () => {
  const raw = [
    { date: '2030-01-01', muscleMassKg: 55.2, bodyFatKg: 24.0, bodyFatPercent: 28.0, estimated: false },
    { date: '2030-01-02', muscleMassKg: 56.4, bodyFatKg: 23.1, bodyFatPercent: 27.1, estimated: false },
  ];
  const res = plainOf(calibrateBodyComposition(raw, []));
  assert.equal(res.calibrated, false);
  assert.equal(res.series.length, 2);
  assert.equal(res.meta.inbodyCount, 0);
});

test('calibrateBodyComposition은 일별 노이즈를 완화하고 인바디 실측일에 정확히 맞춘 뒤 구간 오프셋을 보간한다', () => {
  // Garmin은 근육량이 55kg대(인바디 골격근 35kg대와 약 20kg 차이)이고 매일 ±1.0kg 들쭉날쭉하다.
  const raw = [];
  const ewma = [];
  for (let i = 0; i < 40; i += 1) {
    const d = isoOf(i);
    const weight = 86.0 - i * 0.1;
    const jitter = (i % 2 === 0 ? 1 : -1) * 0.9;
    const garminMuscle = 55.0 + jitter;
    const garminFat = 25.0 - i * 0.08 - jitter;
    raw.push({
      date: d,
      muscleMassKg: Math.round(garminMuscle * 100) / 100,
      bodyFatKg: Math.round(garminFat * 100) / 100,
      bodyFatPercent: Math.round((garminFat / weight) * 10000) / 100,
      estimated: false,
    });
    ewma.push({ date: d, valueKg: Math.round(weight * 100) / 100 });
  }
  const inbody = [
    { date: isoOf(5), weightKg: 85.5, skeletalMuscleKg: 35.0, bodyFatKg: 22.0, bodyFatPct: 25.7, visceralFat: 11 },
    { date: isoOf(25), weightKg: 83.5, skeletalMuscleKg: 34.8, bodyFatKg: 20.0, bodyFatPct: 24.0, visceralFat: 10 },
  ];

  const res = plainOf(calibrateBodyComposition(raw, inbody, { ewmaSeries: ewma }));
  assert.equal(res.calibrated, true);
  assert.equal(res.meta.inbodyCount, 2);
  assert.equal(res.meta.muscleAnchorCount, 2);
  assert.equal(res.meta.fatAnchorCount, 2);

  const byDate = new Map(res.series.map((p) => [p.date, p]));
  // 인바디 실측일은 실측값과 정확히 일치하고 앵커로 표시된다.
  const a1 = byDate.get(isoOf(5));
  assert.equal(a1.inbodyAnchor, true);
  assert.equal(a1.source, 'inbody');
  assert.equal(a1.muscleMassKg, 35.0);
  assert.equal(a1.bodyFatKg, 22.0);
  assert.equal(a1.bodyFatPercent, 25.7);

  const a2 = byDate.get(isoOf(25));
  assert.equal(a2.inbodyAnchor, true);
  assert.equal(a2.muscleMassKg, 34.8);
  assert.equal(a2.bodyFatKg, 20.0);

  // 보정된 구간은 Garmin의 ±1.8kg 일간 점프가 크게 줄어들고 인바디 스케일(34~36kg, 18~23kg)에 머문다.
  const mid = byDate.get(isoOf(15));
  assert.equal(mid.inbodyAnchor, false);
  assert.equal(mid.source, 'calibrated');
  assert.ok(mid.muscleMassKg >= 34.5 && mid.muscleMassKg <= 35.3, `mid muscle ${mid.muscleMassKg}`);
  assert.ok(mid.bodyFatKg >= 20.5 && mid.bodyFatKg <= 21.5, `mid fat ${mid.bodyFatKg}`);

  const maxStep = (arr, fn) => {
    let m = 0;
    for (let i = 1; i < arr.length; i += 1) m = Math.max(m, Math.abs(fn(arr[i]) - fn(arr[i - 1])));
    return m;
  };
  const rawMaxMuscleJump = maxStep(raw, (p) => p.muscleMassKg);
  const calMaxMuscleJump = maxStep(res.series, (p) => p.muscleMassKg);
  assert.ok(calMaxMuscleJump < rawMaxMuscleJump * 0.3, `cal jump ${calMaxMuscleJump} vs raw ${rawMaxMuscleJump}`);

  // 마지막 인바디 이후 구간(day 35)도 마지막 오프셋을 유지해 Garmin 추세를 이어간다.
  const tail = byDate.get(isoOf(35));
  assert.equal(tail.source, 'calibrated');
  assert.ok(tail.muscleMassKg >= 34.3 && tail.muscleMassKg <= 35.3, `tail muscle ${tail.muscleMassKg}`);
  assert.ok(tail.bodyFatKg < 20.0, `tail fat should continue decreasing: ${tail.bodyFatKg}`);
});

test('calibrateBodyComposition은 Garmin 기록이 없는 인바디 측정일도 시계열에 포함하고 보간 앵커로 활용한다', () => {
  const raw = [
    { date: '2030-01-01', muscleMassKg: 54.0, bodyFatKg: 24.0, bodyFatPercent: 28.0, estimated: false },
    { date: '2030-01-05', muscleMassKg: 54.0, bodyFatKg: 23.6, bodyFatPercent: 27.6, estimated: false },
    { date: '2030-01-10', muscleMassKg: 54.0, bodyFatKg: 23.1, bodyFatPercent: 27.2, estimated: false },
  ];
  const inbody = [
    { date: '2030-01-03', weightKg: 85.0, skeletalMuscleKg: 34.5, bodyFatKg: 21.0, bodyFatPct: 24.7 },
  ];
  const res = plainOf(calibrateBodyComposition(raw, inbody));
  assert.equal(res.calibrated, true);
  assert.equal(res.series.length, 4);
  const anchor = res.series.find((p) => p.date === '2030-01-03');
  assert.equal(anchor.inbodyAnchor, true);
  assert.equal(anchor.muscleMassKg, 34.5);
  assert.equal(anchor.bodyFatKg, 21.0);
  // Garmin 근육량(54.0)은 -19.5kg 오프셋이 적용되어 34.5kg에 맞춰진다.
  const day10 = res.series.find((p) => p.date === '2030-01-10');
  assert.equal(day10.muscleMassKg, 34.5);
});

test('summarizeBodyComposition은 보정 시계열의 최신값, 30일 대비 변화, 인바디 내장지방을 계산한다', () => {
  const series = [
    { date: isoOf(0), muscleMassKg: 35.2, bodyFatKg: 22.4, bodyFatPercent: 26.2 },
    { date: isoOf(15), muscleMassKg: 35.1, bodyFatKg: 21.2, bodyFatPercent: 25.1 },
    { date: isoOf(30), muscleMassKg: 35.0, bodyFatKg: 20.0, bodyFatPercent: 24.0 },
  ];
  const inbody = [
    { date: isoOf(0), visceralFat: 11 },
    { date: isoOf(20), visceralFat: 9 },
  ];
  const summary = plainOf(summarizeBodyComposition(series, inbody, { visceralFat: 13 }));
  assert.equal(summary.muscleMassKg, 35.0);
  assert.equal(summary.muscleMassDelta30d, -0.2);
  assert.equal(summary.bodyFatKg, 20.0);
  assert.equal(summary.bodyFatKgDelta30d, -2.4);
  assert.equal(summary.bodyFatPercent, 24.0);
  assert.equal(summary.bodyFatDelta30d, -2.2);
  assert.equal(summary.visceralFat, 9);

  // 인바디에 내장지방이 없으면 Garmin current fallback을 쓴다.
  const fallback = plainOf(summarizeBodyComposition(series, [], { visceralFat: 13 }));
  assert.equal(fallback.visceralFat, 13);
});

// ---------- 인바디 보정 바로잡기 (2026-12-22) ----------
// 지어낸 이력: 체중은 하루 0.07 kg, 체지방은 0.055 kg씩 줄고 골격근은 muscleAt(i)를 따른다. 사흘에 한 번 실측하고 나머지는 추정일이다.
const DROP_VERDICT = '최근 8주 동안 골격근이 계속 줄었습니다. 활동량과 단백질 섭취를 점검해 보세요.';
function bodyHistory(days, { muscleAt = () => 54, weightPerDay = 0.07, every = 3 } = {}) {
  const bodyComposition = [];
  const ewma = [];
  for (let i = 0; i < days; i += 1) {
    const weight = 95 - weightPerDay * i;
    const fat = 30 - 0.055 * i;
    bodyComposition.push({
      date: isoOf(i), muscleMassKg: Math.round(muscleAt(i) * 100) / 100, bodyFatKg: Math.round(fat * 100) / 100,
      bodyFatPercent: Math.round((fat / weight) * 10000) / 100, estimated: i % every !== 0,
    });
    ewma.push({ date: isoOf(i), valueKg: Math.round(weight * 100) / 100 });
  }
  return { bodyComposition, ewma, daily: ewma };
}
const inbodyRec = (i, weightKg, skeletalMuscleKg, bodyFatKg, extra = {}) => ({
  date: isoOf(i), weightKg, skeletalMuscleKg, bodyFatKg, bodyFatPct: Math.round((bodyFatKg / weightKg) * 1000) / 10, ...extra,
});
const calibrate = (hist, records) => plainOf(calibrateBodyComposition(hist.bodyComposition, records, { ewmaSeries: hist.ewma, dailySeries: hist.daily }));
test('구성의 글자: 늘어난 성분과 100%를 넘는 몫에는 %를 쓰지 않는다', () => {
  const textsOf = (totalLossKg, fatLossKg, muscleLossKg, otherLossKg) => {
    const share = (kg) => (kg / totalLossKg) * 100;
    return JSON.parse(JSON.stringify(helpers.breakdownTexts({
      totalLossKg, fatLossKg, muscleLossKg, otherLossKg,
      fatSharePct: share(fatLossKg), muscleSharePct: share(muscleLossKg), otherSharePct: share(otherLossKg),
    })));
  };
  const usual = textsOf(2, 1.5, 0.3, 0.2);
  assert.deepEqual(usual.items.map(({ kg, pct }) => [kg, pct]), [['−1.5 kg', '75%'], ['−0.3 kg', '15%'], ['−0.2 kg', '10%']]);
  assert.equal(usual.spoken, '지방 75%, 근육 15%, 기타 10%');
  assert.equal(usual.note, '');

  const faster = textsOf(1.8, 3.1, -0.12, -1.18);
  assert.deepEqual(faster.items.map(({ kg, pct }) => [kg, pct]), [['−3.1 kg', ''], ['+0.1 kg', ''], ['+1.2 kg', '']]);
  assert.equal(faster.spoken, '지방 −3.1 kg, 근육 +0.1 kg, 기타 +1.2 kg');
  assert.match(faster.note, /지방이 체중보다 더 줄었습니다/);

  // 근육만 조금 늘면 나머지의 몫은 그대로 읽을 수 있다. 반올림해 0이면 부호를 붙이지 않는다.
  assert.deepEqual(textsOf(2, 1.8, -0.02, 0.22).items.map(({ kg, pct }) => [kg, pct]), [['−1.8 kg', '90%'], ['0.0 kg', ''], ['−0.2 kg', '11%']]);
});

const breakdownOf = (hist, series, range, end = null) => plainOf(bodyCompositionBreakdown({ ...hist, bodyComposition: series }, range, end));

test('Garmin 자료와 이어지지 않는 옛 인바디 기록은 보정 시계열과 감량 구성에 넣지 않는다', () => {
  const hist = bodyHistory(200);
  const old = [inbodyRec(-1400, 80, 33, 18), inbodyRec(-900, 86, 32, 24), inbodyRec(-15, 95.5, 32.4, 30.6)];
  const recent = [inbodyRec(60, 90.9, 32.1, 26.4), inbodyRec(180, 82.5, 31.9, 20)];
  const mixed = calibrate(hist, [...old, ...recent]);
  const clean = calibrate(hist, recent);
  assert.equal(mixed.series[0].date, isoOf(0));
  assert.deepEqual(mixed.series, clean.series);
  assert.deepEqual(mixed.records.map((r) => r.date), recent.map((r) => r.date));

  const all = breakdownOf(hist, mixed.series, 'all');
  const raw = breakdownOf(hist, hist.bodyComposition, 'all');
  assert.equal(all.status, 'ok');
  assert.equal(all.fromDate, isoOf(0));
  assert.equal(all.totalLossKg, raw.totalLossKg);
});

test('Garmin 첫 기록보다 며칠 앞선 인바디 기록은 남기고 그날부터 감량 구성을 센다', () => {
  const hist = bodyHistory(200);
  const res = calibrate(hist, [inbodyRec(-1400, 80, 33, 18), inbodyRec(-3, 95.6, 32.4, 30.4), inbodyRec(180, 82.5, 31.9, 20)]);
  assert.equal(res.series[0].date, isoOf(-3));
  assert.equal(res.series[0].muscleMassKg, 32.4);
  assert.equal(res.series[0].inbodyAnchor, true);
  assert.equal(res.meta.usedCount, 2);
  // 그날은 추세가 없으므로 가장 가까운 추세 체중(첫날 95.0)을 쓴다. 인바디 체중(95.6)은 섞지 않는다.
  assert.equal(res.series[0].weightKg, 95);
  assert.equal(breakdownOf(hist, res.series, 'all').fromDate, isoOf(-3));
  // 14일 앞까지가 이어진 기록이다.
  assert.equal(calibrate(hist, [inbodyRec(-14, 95.6, 32.4, 30.4)]).series[0].date, isoOf(-14));
});

test('저울 자료가 끊긴 뒤에 잰 인바디 기록은 보정에 못 써도 화면에 남긴다', () => {
  const hist = bodyHistory(60);
  const res = calibrate(hist, [inbodyRec(30, 92.9, 32.2, 28), inbodyRec(100, 88, 32, 24.5)]);
  assert.equal(res.series[res.series.length - 1].date, isoOf(100));
  assert.equal(res.meta.usedCount, 1);
});

test('보정 횟수는 골격근이나 체지방 가운데 하나라도 보정에 쓴 측정의 수다', () => {
  const hist = bodyHistory(200);
  const fatOnly = { date: isoOf(90), weightKg: 88.7, bodyFatKg: 24.8 };
  const muscleOnly = { date: isoOf(120), skeletalMuscleKg: 32 };
  const res = calibrate(hist, [inbodyRec(-900, 86, 32, 24), inbodyRec(60, 90.9, 32.1, 26.4), fatOnly, muscleOnly, inbodyRec(180, 82.5, 31.9, 20)]);
  assert.deepEqual([res.meta.muscleAnchorCount, res.meta.fatAnchorCount], [3, 3]);
  assert.equal(res.meta.usedCount, 4);
  assert.equal(res.calibrated, true);
});

test('보정에 쓸 수 있는 인바디 기록이 없으면 원본을 그대로 돌려준다', () => {
  const hist = bodyHistory(100);
  const old = calibrate(hist, [inbodyRec(-1400, 80, 33, 18), inbodyRec(-900, 86, 32, 24)]);
  assert.equal(old.calibrated, false);
  assert.equal(old.meta.usedCount, 0);
  assert.deepEqual(old.series, hist.bodyComposition);
  assert.equal(calibrate({ bodyComposition: [], ewma: [], daily: [] }, [inbodyRec(0, 90, 32, 27)]).calibrated, false);
});

test('인바디를 잰 날에도 감량 구성의 체중은 추세 체중이다', () => {
  const hist = bodyHistory(200);
  const last = isoOf(199);
  const before = [inbodyRec(60, 90.9, 32.1, 26.4)];
  // 마지막 날 인바디를 쟀고 그 체중이 추세(81.07)보다 0.8 kg 가볍다.
  const measuredToday = calibrate(hist, [...before, inbodyRec(199, 80.3, 31.9, 19)]);
  const notToday = calibrate(hist, before);
  assert.equal(measuredToday.series.at(-1).weightKg, 81.07);
  for (const range of [30, 90, 'all']) {
    assert.equal(breakdownOf(hist, measuredToday.series, range, last).totalLossKg, breakdownOf(hist, notToday.series, range, last).totalLossKg);
  }
  // 체지방률과 체지방량은 잰 값 그대로다.
  assert.equal(measuredToday.series.at(-1).bodyFatKg, 19);
  assert.equal(measuredToday.series.at(-1).bodyFatPercent, 23.7);
});

test('골격근 감소 경고: 28일 간격으로 두 번 이어서 0.2 kg 넘게 줄면 고른 기간과 상관없이 울린다', () => {
  const end = isoOf(119);
  const falling = bodyHistory(120, { muscleAt: (i) => 54 - 0.01 * i });
  for (const range of [30, 90, 180, 'all']) {
    const res = breakdownOf(falling, falling.bodyComposition, range, end);
    assert.equal(res.consecutiveMuscleDrop, true, `range ${range}`);
    assert.equal(res.muscleGuard, true);
    assert.equal(res.tone, 'warn');
    assert.equal(res.verdict, DROP_VERDICT);
    assert.ok(res.muscleSharePct <= 25);
  }
  // 28일에 0.17 kg이면 울리지 않는다.
  const slow = bodyHistory(120, { muscleAt: (i) => 54 - 0.006 * i });
  assert.equal(breakdownOf(slow, slow.bodyComposition, 90, end).consecutiveMuscleDrop, false);
  // 앞 28일에만 줄었으면(그 뒤 유지) 울리지 않는다.
  const stopped = bodyHistory(120, { muscleAt: (i) => 54 - 0.02 * Math.min(i, 80) });
  assert.equal(breakdownOf(stopped, stopped.bodyComposition, 90, end).consecutiveMuscleDrop, false);
  // 감량폭이 0.5 kg보다 작아도 같은 문장으로 알린다.
  const noLoss = bodyHistory(120, { muscleAt: (i) => 54 - 0.01 * i, weightPerDay: 0.001 });
  const insufficient = breakdownOf(noLoss, noLoss.bodyComposition, 90, end);
  assert.deepEqual([insufficient.status, insufficient.tone, insufficient.verdict], ['insufficient', 'warn', DROP_VERDICT]);
});

test('골격근 감소 경고: 실측 기록이 56일이 안 되거나 최근 실측이 없으면 판정하지 않는다', () => {
  const muscleAt = (i) => 54 - 0.03 * i;
  const dropIn = (hist, end) => breakdownOf(hist, hist.bodyComposition, 'all', end).consecutiveMuscleDrop;
  assert.equal(dropIn(bodyHistory(56, { muscleAt, every: 1 }), isoOf(55)), false); // 첫날부터 55일째
  assert.equal(dropIn(bodyHistory(57, { muscleAt, every: 1 }), isoOf(56)), true); // 56일째
  // 체성분 실측이 90일째에 끊기고 추정일만 이어진다.
  const stale = bodyHistory(120, { muscleAt });
  stale.bodyComposition.forEach((p, i) => { if (i > 90) p.estimated = true; });
  assert.equal(dropIn(stale, isoOf(119)), false);
});

test('골격근 감소 경고: Garmin 원본의 하루 잡음은 경고로 보지 않는다', () => {
  // 56일, 28일, 0일 전 실측만 0.35 kg씩 벌어져 있고 둘레의 값은 그대로다.
  const spike = { 63: 0.35, 91: 0, 119: -0.35 };
  const hist = bodyHistory(120, { muscleAt: (i) => 54 + (spike[i] ?? 0), every: 1 });
  assert.equal(breakdownOf(hist, hist.bodyComposition, 90, isoOf(119)).consecutiveMuscleDrop, false);
});

test('골격근 감소 경고는 인바디 보정 시계열에서도 같은 기준이다', () => {
  const end = isoOf(119);
  const falling = bodyHistory(120, { muscleAt: (i) => 54 - 0.01 * i });
  const drop = calibrate(falling, [inbodyRec(30, 92.9, 32, 28), inbodyRec(90, 88.7, 31.4, 25)]);
  assert.equal(breakdownOf(falling, drop.series, 30, end).consecutiveMuscleDrop, true);
  const flat = bodyHistory(120);
  const steady = calibrate(flat, [inbodyRec(30, 92.9, 32, 28), inbodyRec(90, 88.7, 32, 25)]);
  assert.equal(breakdownOf(flat, steady.series, 30, end).consecutiveMuscleDrop, false);
});
