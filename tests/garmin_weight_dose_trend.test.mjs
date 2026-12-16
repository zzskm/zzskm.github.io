// 용량 구간별 체중 추세(dose-trend.js)의 계산과 글자. 체중, 날짜, 용량은 모두 지어낸 값이다.
// 기대값은 손으로 계산해 적었다. 구현의 식을 여기에 다시 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const T = require('../garmin-weight/dose-trend.js');

// ---------- 시험 자료를 만드는 도구 ----------
// D(0)은 2030-03-01이다. 아래의 날짜는 모두 이날부터 센 일수다.
const D = (n) => new Date(Date.UTC(2030, 2, 1 + n)).toISOString().slice(0, 10);
const shots = (...pairs) => pairs.map(([day, mg], i) => ({ id: i + 1, date: D(day), title: '메모', content: `${mg}mg` }));
const daily = (...pairs) => pairs.map(([day, valueKg]) => ({ date: D(day), valueKg }));

const EPS = 1e-9;
function close(actual, expected, label) {
  if (expected === null) {
    assert.equal(actual, null, `${label}: null이어야 한다`);
    return;
  }
  assert.equal(typeof actual, 'number', `${label}: 숫자여야 한다(받은 값 ${actual})`);
  assert.ok(Math.abs(actual - expected) < EPS, `${label}: ${expected}이어야 하는데 ${actual}`);
}
// 적은 항목만 비교한다. 숫자는 허용 오차를 둔다.
function fields(actual, expected, label) {
  assert.ok(actual && typeof actual === 'object', `${label}: 값이 없다`);
  for (const [key, want] of Object.entries(expected)) {
    if (typeof want === 'number') close(actual[key], want, `${label}.${key}`);
    else assert.equal(actual[key], want, `${label}.${key}`);
  }
}
function build(notes, measured, todayDay) {
  const trend = T.build({ notes, daily: measured, today: D(todayDay) });
  assert.ok(trend, 'build가 null을 돌려줬다');
  return trend;
}
// 점을 [일수, 체중, 용량, 주차]로 적어 비교한다.
function points(actual, expected, label) {
  assert.ok(Array.isArray(actual), `${label}: 배열이어야 한다`);
  assert.deepEqual(actual.map((p) => p.date), expected.map(([day]) => D(day)), `${label}의 날짜`);
  expected.forEach(([day, kg, dose, week], i) => fields(actual[i], { kg, dose, week }, `${label} ${D(day)}`));
}
function textOf(period) {
  const text = T.periodText(period);
  assert.ok(text, 'periodText가 값을 돌려주지 않았다');
  return text;
}
function headlineOf(trend) {
  const text = T.headline(trend);
  assert.ok(text, 'headline이 값을 돌려주지 않았다');
  return text;
}

// 주 자료: 투약 전 측정, 2.5 → 5 → 7.5 → 5(감량, 전에 쓰던 용량), 오늘은 D(120).
const MAIN_NOTES = shots(
  [28, 2.5], [35, 2.5], [42, 2.5], [49, 2.5],
  [56, 5], [63, 5], [70, 5], [77, 5],
  [84, 7.5], [91, 7.5],
  [98, 5], [105, 5], [112, 5]);
const MAIN_DAILY = daily(
  [-2, 99], [3, 97], [10, 96.4],
  [28, 96], [35, 95.2], [42, 94.1], [49, 93.5],
  [56, 92.8], [60, 92.5], [63, 92], [70, 91.4], [77, 90.9],
  [84, 90.2], [91, 89.6],
  [98, 89], [105, 89.3], [112, 88.7], [119, 88.4]);
const main = () => build(MAIN_NOTES, MAIN_DAILY, 120);

test('시험 날짜 도구가 맞는 날짜를 만든다', () => {
  assert.equal(D(0), '2030-03-01');
  assert.equal(D(31), '2030-04-01');
  assert.equal(D(-1), '2030-02-28');
});

// ---------- private-log.js에서 옮겨 온 함수 ----------

test('설정 줄은 단계와 펜으로 시작하는 줄이다', () => {
  for (const line of ['단계: 2.5, 5', '펜: 20mg', '펜：20mg', '  단계 : 2.5']) {
    assert.ok(T.SETTING_LINE.test(line), `설정 줄이어야 한다: ${line}`);
  }
  for (const line of ['2.5mg/20클릭/왼', '새 펜', '펜 교체', '오늘 단계: 유지']) {
    assert.ok(!T.SETTING_LINE.test(line), `설정 줄이 아니어야 한다: ${line}`);
  }
});

test('메모 글자는 제목과 참고를 잇고 설정 줄을 뺀다', () => {
  assert.equal(T.doseText({ title: '메모', content: '2.5mg/왼\n단계: 2.5, 5\r\n펜: 20mg\n끝' }), '메모\n2.5mg/왼\n끝');
});

test('제목이나 참고에서 용량을 꺼낸다(쉼표 소수와 대문자 포함)', () => {
  assert.equal(T.doseOf({ title: '메모', content: '2.5mg 왼쪽' }), 2.5);
  assert.equal(T.doseOf({ title: '메모 5 mg', content: '' }), 5);
  assert.equal(T.doseOf({ title: '메모', content: '7,5MG' }), 7.5);
});

test('용량이 없는 메모는 null이다', () => {
  const dose = T.doseOf({ content: '5mg' });
  assert.equal(dose, 5);
  assert.equal(T.doseOf({ title: '메모', content: '왼쪽 복부' }), null);
  assert.equal(T.doseOf({ title: '메모', content: '5mgx' }), null);
  assert.equal(T.doseOf(null), null);
});

test('설정 줄의 mg와 클릭은 투약으로 읽지 않는다', () => {
  const both = { content: '펜: 1회분 = 7.5mg = 60클릭\n2.5mg/20클릭/왼' };
  assert.equal(T.doseOf(both), 2.5);
  assert.equal(T.noteClicksOf(both), 20);
  const settingsOnly = { content: '단계: 2.5mg, 5mg\n펜: 1회분 = 7.5mg = 60클릭' };
  assert.equal(T.doseOf(settingsOnly), null);
  assert.equal(T.noteClicksOf(settingsOnly), null);
});

test('메모에 적은 클릭 수를 읽는다', () => {
  assert.equal(T.noteClicksOf({ content: '5mg / 40 클릭' }), 40);
  assert.equal(T.noteClicksOf({ content: '5mg' }), null);
});

test('용량 글자는 소수 둘째 자리까지 쓰고 끝의 0은 뺀다', () => {
  assert.equal(T.fmtDose(2.5), '2.5mg');
  assert.equal(T.fmtDose(3), '3mg');
  assert.equal(T.fmtDose(3.75), '3.75mg');
  assert.equal(T.fmtDose(10 / 3), '3.33mg');
});

// ---------- doseNotes ----------

test('투약 메모는 날짜 순, 같은 날은 id 순으로 모두 돌려준다', () => {
  const notes = [
    { id: 10, date: D(7), content: '5mg/40클릭' },
    { id: 3, date: D(14), content: '5mg' },
    { id: 9, date: D(7), content: '2.5mg/20클릭' },
    { id: 20, date: D(0), content: '2.5mg' },
  ];
  const before = [...notes];
  const doses = T.doseNotes(notes);
  assert.deepEqual(doses.map((d) => [d.date, d.mg, d.clicks]),
    [[D(0), 2.5, null], [D(7), 2.5, 20], [D(7), 5, 40], [D(14), 5, null]]);
  assert.equal(doses[1].note, notes[2], '원래 메모를 note로 넘긴다');
  assert.deepEqual(notes, before, '받은 배열의 순서를 바꾸지 않는다');
});

test('until 당일 메모는 남기고 그 뒤 메모는 뺀다', () => {
  const notes = shots([0, 2.5], [7, 2.5], [8, 5]);
  assert.deepEqual(T.doseNotes(notes, D(7)).map((d) => d.date), [D(0), D(7)]);
});

test('until이 없으면 날짜로 빼지 않는다', () => {
  assert.equal(T.doseNotes(shots([0, 2.5], [7, 2.5], [4000, 5])).length, 3);
});

test('날짜 형식이 틀리거나 용량이 없거나 0인 메모는 투약이 아니다', () => {
  const bad = ['2030-3-1', '2030/03/01', '2030-03-01T09:00', '20300301', '', null, undefined]
    .map((date, i) => ({ id: i + 1, date, content: '5mg' }));
  const notes = [
    ...bad,
    { id: 20, date: D(1), content: '0mg' },
    { id: 21, date: D(2), content: '왼쪽 복부' },
    { id: 22, date: D(3), content: '단계: 2.5mg\n펜: 20mg' },
    { id: 23, date: D(4), content: '2.5mg' },
  ];
  assert.deepEqual(T.doseNotes(notes, D(30)).map((d) => [d.date, d.mg]), [[D(4), 2.5]]);
});

// ---------- 구간 나누기 ----------

test('용량이 바뀔 때마다 새 구간이고 감량과 되돌아온 용량도 따로 센다', () => {
  const trend = main();
  assert.deepEqual(trend.periods.map((p) => [p.mg, p.dose, p.fromDate, p.toDate]), [
    [2.5, '2.5mg', D(28), D(56)],
    [5, '5mg', D(56), D(84)],
    [7.5, '7.5mg', D(84), D(98)],
    [5, '5mg', D(98), D(120)],
  ]);
  assert.equal(trend.mg, 5);
  assert.equal(trend.dose, '5mg');
});

test('마지막 구간만 현재이고 색은 첫 구간부터 번갈아 든다', () => {
  const { periods } = main();
  assert.deepEqual(periods.map((p) => p.current), [false, false, false, true]);
  assert.deepEqual(periods.map((p) => p.shade), [true, false, true, false]);
  assert.deepEqual(periods.map((p) => p.before), [false, false, false, false]);
});

test('증량 폭은 바로 앞 구간에 대한 %이고 감량은 음수, 첫 구간은 null이다', () => {
  const { periods } = main();
  close(periods[0].stepPct, null, '2.5mg');
  close(periods[1].stepPct, 100, '2.5 → 5');
  close(periods[2].stepPct, 50, '5 → 7.5');
  assert.ok(Math.abs(periods[3].stepPct + 33.3333333) < 1e-6, `7.5 → 5: ${periods[3].stepPct}`);
});

test('같은 용량을 다른 글자로 적어도 구간을 나누지 않는다', () => {
  const notes = [{ id: 1, date: D(0), content: '2.5mg' }, { id: 2, date: D(7), content: '2,5 MG/왼' }];
  assert.equal(build(notes, daily([0, 90], [7, 89]), 7).periods.length, 1);
});

test('구간의 시작 체중은 첫 투약일, 끝 체중은 다음 구간 첫 투약일의 측정이다', () => {
  const { periods } = main();
  fields(periods[0], { fromKg: 96, toKg: 92.8, changeKg: -3.2 }, '2.5mg');
  fields(periods[1], { fromKg: 92.8, toKg: 90.2, changeKg: -2.6 }, '5mg');
  fields(periods[2], { fromKg: 90.2, toKg: 89, changeKg: -1.2 }, '7.5mg');
});

test('현재 구간의 끝 체중은 마지막 측정이다', () => {
  fields(main().periods[3], { fromKg: 89, toKg: 88.4, changeKg: -0.6 }, '현재 5mg');
});

// ---------- 미래 메모, 같은 날 메모 ----------

test('오늘보다 뒤 날짜의 메모는 구간과 선에 들어가지 않는다', () => {
  const trend = build(shots([0, 2.5], [7, 2.5], [15, 5]), daily([0, 90], [7, 89], [14, 88.5]), 14);
  assert.deepEqual(trend.periods.map((p) => p.mg), [2.5]);
  assert.equal(trend.dose, '2.5mg');
  points(trend.line, [[0, 90, '2.5mg', 1], [7, 89, '2.5mg', 2], [14, 88.5, '2.5mg', 3]], '선');
});

test('오늘 날짜의 메모는 들어간다', () => {
  const trend = build(shots([0, 2.5], [14, 5]), daily([0, 90], [14, 88.5]), 14);
  assert.deepEqual(trend.periods.map((p) => p.mg), [2.5, 5]);
});

test('같은 날 메모가 여럿이면 id가 가장 큰 투약을 쓴다', () => {
  // 9와 10은 글자로 비교하면 순서가 뒤집힌다. 11은 용량이 없는 메모다.
  const notes = [
    { id: 11, date: D(7), content: '왼쪽 복부' },
    { id: 10, date: D(7), content: '5mg' },
    { id: 9, date: D(7), content: '2.5mg' },
    { id: 1, date: D(0), content: '2.5mg' },
  ];
  const trend = build(notes, daily([0, 90], [7, 89]), 7);
  assert.deepEqual(trend.periods.map((p) => [p.mg, p.fromDate]), [[2.5, D(0)], [5, D(7)]]);
  points(trend.line, [[0, 90, '2.5mg', 1], [7, 89, '5mg', 1]], '선');
});

test('같은 날 잘못 적은 용량을 고친 메모는 구간을 하나 더 만들지 않는다', () => {
  const notes = [
    { id: 1, date: D(0), content: '2.5mg' },
    { id: 2, date: D(7), content: '25mg' },
    { id: 3, date: D(7), content: '2.5mg' },
  ];
  assert.deepEqual(build(notes, daily([0, 90], [7, 89]), 7).periods.map((p) => p.mg), [2.5]);
});

// ---------- 그날의 체중(앞뒤 3일) ----------

// 투약은 D(28) 하나. D(40)의 측정은 선이 비지 않게 하는 마지막 측정이다.
const firstPoint = (...around) => build(shots([28, 5]), daily(...around, [40, 70]), 40).line[0];
const NEAR_CASES = [
  ['그날 측정이 있으면 그 값을 쓴다', [[27, 81], [28, 80], [29, 79]], 28, 80],
  ['하루 앞과 하루 뒤가 같은 거리면 앞쪽을 쓴다', [[27, 81], [29, 79]], 27, 81],
  ['하루 뒤가 이틀 앞보다 가깝다', [[26, 82], [29, 79]], 29, 79],
  ['이틀 앞과 이틀 뒤가 같은 거리면 앞쪽을 쓴다', [[26, 82], [30, 78]], 26, 82],
  ['이틀 뒤가 사흘 앞보다 가깝다', [[25, 83], [30, 78]], 30, 78],
  ['사흘 앞과 사흘 뒤가 같은 거리면 앞쪽을 쓴다', [[25, 83], [31, 77]], 25, 83],
  ['사흘 뒤까지는 쓴다', [[31, 77]], 31, 77],
];
for (const [name, around, day, kg] of NEAR_CASES) {
  test(`투약일 체중: ${name}`, () => {
    fields(firstPoint(...around), { date: D(day), kg }, '첫 점');
  });
}

test('투약일 체중: 나흘 떨어진 측정은 쓰지 않는다', () => {
  const trend = build(shots([28, 5]), daily([24, 84], [32, 76], [40, 70]), 40);
  close(trend.periods[0].fromKg, null, '시작 체중');
  points(trend.line, [[40, 70, '5mg', 2]], '선');
});

test('측정일이 투약일과 달라도 구간의 날짜는 투약일이다', () => {
  const trend = build(shots([28, 2.5], [42, 5]), daily([27, 81], [43, 79], [50, 78]), 50);
  assert.deepEqual(trend.periods.map((p) => [p.fromDate, p.toDate]), [[D(28), D(42)], [D(42), D(50)]]);
  fields(trend.periods[0], { fromKg: 81, toKg: 79, changeKg: -2 }, '2.5mg');
});

test('값이 없거나 숫자가 아닌 측정과 날짜 없는 측정은 건너뛴다', () => {
  const measured = [
    { valueKg: 60 }, { date: D(0), valueKg: null }, { date: D(1), valueKg: 90 },
    { date: D(7), valueKg: NaN }, { date: D(8) }, { date: D(9), valueKg: 89 }, { date: D(10), valueKg: null },
  ];
  const trend = build(shots([0, 5], [7, 5]), measured, 10);
  points(trend.line, [[1, 90, '5mg', 1], [9, 89, '5mg', 2]], '선');
  fields(trend.last, { date: D(9), kg: 89 }, '마지막 측정');
});

// ---------- 반올림과 합계 ----------

test('체중은 먼저 0.1 kg로 반올림하고 그 값끼리 뺀다', () => {
  // 90.04 → 90.0, 89.95 → 90.0. 반올림하지 않고 빼면 −0.09라 −0.1이 된다.
  const flat = build(shots([0, 5]), daily([0, 90.04], [7, 89.95]), 7);
  fields(flat.first, { kg: 90 }, '첫 체중');
  fields(flat.last, { kg: 90 }, '마지막 체중');
  close(flat.changeKg, 0, '변화');
  // 84.26 → 84.3, 82.44 → 82.4. 그냥 빼면 −1.82다.
  const drop = build(shots([0, 5]), daily([0, 84.26], [7, 82.44]), 7);
  close(drop.changeKg, -1.9, '변화');
});

test('전체 변화는 첫 점에서 마지막 점까지이고 %는 반올림하지 않는다', () => {
  const trend = main();
  fields(trend.first, { date: D(28), kg: 96 }, '첫 체중');
  fields(trend.last, { date: D(119), kg: 88.4 }, '마지막 체중');
  close(trend.changeKg, -7.6, '변화');
  // 7.6 ÷ 96 = 0.0791666…
  assert.ok(Math.abs(trend.changePct + 7.9166666667) < 1e-6, `변화율 ${trend.changePct}`);
});

// 구간별 변화(null은 시작과 끝이 같은 측정)와 전체 변화를 손으로 계산했다.
const SUM_CASES = [
  ['주 자료', MAIN_NOTES, MAIN_DAILY, 120, [-3.2, -2.6, -1.2, -0.6], -7.6],
  // 84.3 → 83.8 → 83.4 → 83.0 → 82.4
  ['소수 둘째 자리 측정', shots([0, 2.5], [7, 5], [14, 7.5], [21, 10]),
    daily([0, 84.26], [7, 83.84], [14, 83.36], [21, 82.96], [28, 82.44]), 28, [-0.5, -0.4, -0.4, -0.6], -1.9],
  // 90.0(D1) → 89.2(D6) → 89.9(D15) → 90.5(D20)
  ['투약일에 재지 않았고 체중이 늘어난 구간', shots([0, 5], [7, 7.5], [14, 5]),
    daily([1, 90], [6, 89.2], [15, 89.9], [20, 90.5]), 21, [-0.8, 0.7, 0.6], 0.5],
  ['오늘 용량을 바꿈', shots([0, 2.5], [7, 5]), daily([0, 80], [7, 79.2]), 7, [-0.8, null], -0.8],
  ['이틀 만에 용량을 바꿔 측정 하나를 함께 씀', shots([0, 2.5], [2, 5], [9, 7.5]),
    daily([1, 80], [9, 79.5], [12, 79.1]), 12, [null, -0.5, -0.4], -0.9],
];
for (const [name, notes, measured, today, changes, total] of SUM_CASES) {
  test(`목록 변화의 합이 전체 변화와 같다: ${name}`, () => {
    const trend = build(notes, measured, today);
    assert.equal(trend.periods.length, changes.length, '구간 수');
    changes.forEach((change, i) => close(trend.periods[i].changeKg, change, `구간 ${i + 1}의 변화`));
    close(trend.changeKg, total, '전체 변화');
    close(trend.periods.reduce((sum, p) => sum + (p.changeKg ?? 0), 0), total, '목록 변화의 합');
  });
}

// ---------- 투약 1회, 측정 없음 ----------

test('투약 1회, 측정 1개: 점이 하나라 변화가 없다', () => {
  const trend = build(shots([0, 2.5]), daily([0, 72.5]), 0);
  points(trend.line, [[0, 72.5, '2.5mg', 1]], '선');
  points(trend.dots, [], '다른 날 점');
  fields(trend, { changeKg: null, changePct: null, weeksOnDose: 1, weeksTotal: 1, before: null }, 'trend');
  assert.equal(trend.periods.length, 1);
  fields(trend.periods[0], { current: true, weeks: 1, fromKg: 72.5, toKg: 72.5, changeKg: null, perWeekKg: null }, '구간');
  fields(trend.axis, { fromDate: D(0), toDate: D(0), minKg: 72.5, maxKg: 72.5 }, '축');
});

test('투약 1회 뒤에 잰 값이 있으면 선의 점은 둘이다', () => {
  const trend = build(shots([0, 2.5]), daily([0, 72.5], [2, 72.4], [4, 72]), 4);
  points(trend.line, [[0, 72.5, '2.5mg', 1], [4, 72, '2.5mg', 1]], '선');
  points(trend.dots, [[2, 72.4, '2.5mg', 1]], '다른 날 점');
  close(trend.changeKg, -0.5, '변화');
});

test('투약 메모가 없으면 null이다', () => {
  const measured = daily([0, 90], [7, 89]);
  build(shots([0, 5]), measured, 7); // 같은 측정으로 투약이 있으면 null이 아니다.
  const none = {
    '메모 없음': [],
    '용량 없는 메모': [{ id: 1, date: D(0), content: '왼쪽 복부' }],
    '설정만 적은 메모': [{ id: 1, date: D(0), content: '단계: 2.5mg, 5mg\n펜: 20mg' }],
    '미래 메모만': shots([8, 5]),
  };
  for (const [name, notes] of Object.entries(none)) {
    assert.equal(T.build({ notes, daily: measured, today: D(7) }), null, name);
  }
});

test('측정이 하나도 없으면 null이다', () => {
  const notes = shots([0, 5], [7, 5]);
  build(notes, daily([0, 90]), 7);
  assert.equal(T.build({ notes, daily: [], today: D(7) }), null, '빈 목록');
  assert.equal(T.build({ notes, daily: daily([0, null], [7, null]), today: D(7) }), null, '값이 없는 날만');
});

test('첫 투약보다 나흘 이상 앞선 측정뿐이면 선에 찍을 점이 없어 null이다', () => {
  const notes = shots([28, 5]);
  build(notes, daily([10, 90], [25, 89]), 30); // 사흘 앞이면 점이 된다.
  assert.equal(T.build({ notes, daily: daily([10, 90], [24, 89]), today: D(30) }), null);
});

test('시작 체중만 없으면 변화는 null이고 끝 체중은 남는다', () => {
  // 첫 투약 D(0)의 앞뒤 3일에 측정이 없다.
  const trend = build(shots([0, 2.5], [7, 2.5], [28, 5]), daily([7, 88], [28, 86], [35, 85]), 35);
  fields(trend.periods[0], { fromKg: null, toKg: 86, changeKg: null, perWeekKg: null }, '2.5mg');
  fields(trend.first, { date: D(7), kg: 88 }, '첫 체중');
  close(trend.changeKg, -3, '전체 변화');
});

test('끝난 구간의 끝 체중만 없으면 변화는 null이다', () => {
  const trend = build(shots([0, 2.5], [28, 5]), daily([0, 90], [20, 88], [40, 85]), 40);
  fields(trend.periods[0], { fromKg: 90, toKg: null, changeKg: null, perWeekKg: null }, '2.5mg');
  fields(trend.periods[1], { fromKg: null, toKg: 85, changeKg: null, perWeekKg: null }, '5mg');
});

test('끝난 구간에 시작과 끝 체중이 모두 없을 수 있다', () => {
  const trend = build(shots([0, 2.5], [14, 5], [28, 7.5]), daily([0, 90], [7, 89], [21, 87], [40, 85]), 40);
  fields(trend.periods[1], { fromKg: null, toKg: null, changeKg: null, perWeekKg: null, weeks: 2 }, '5mg');
});

test('현재 구간이 시작된 뒤 측정이 없고 마지막 측정이 사흘보다 앞이면 끝 체중도 없다', () => {
  const trend = build(shots([0, 2.5], [10, 5]), daily([0, 90], [5, 89]), 12);
  fields(trend.periods[0], { fromKg: 90, toKg: null, changeKg: null }, '2.5mg');
  fields(trend.periods[1], { current: true, fromKg: null, toKg: null, changeKg: null, perWeekKg: null }, '현재 5mg');
  fields(trend.last, { date: D(5), kg: 89 }, '마지막 체중');
});

test('용량을 바꾸기 전에 잰 마지막 점은 잰 날의 용량과 주차를 쓴다', () => {
  // D(5)는 아직 2.5mg 1주차다. 현재 용량(5mg, D(10)부터)으로 쓰면 0주차가 된다.
  const trend = build(shots([0, 2.5], [10, 5]), daily([0, 90], [5, 89]), 12);
  points(trend.line, [[0, 90, '2.5mg', 1], [5, 89, '2.5mg', 1]], '선');
});

test('오늘 용량을 바꿔 시작과 끝이 같은 측정이면 변화 대신 값만 남긴다', () => {
  const measuredToday = build(shots([0, 2.5], [7, 5]), daily([0, 80], [7, 79.2]), 7);
  fields(measuredToday.periods[1], { fromKg: 79.2, toKg: 79.2, changeKg: null, perWeekKg: null, weeks: 1 }, '오늘 잰 경우');
  const measuredBefore = build(shots([0, 2.5], [7, 5]), daily([0, 80], [5, 79.4]), 7);
  fields(measuredBefore.periods[1], { fromKg: 79.4, toKg: 79.4, changeKg: null, perWeekKg: null, weeks: 1 }, '이틀 앞에 잰 경우');
});

test('다른 날 잰 값이 같으면 변화는 null이 아니라 0이다', () => {
  const trend = build(shots([0, 2.5]), daily([0, 80], [14, 80]), 14);
  close(trend.periods[0].changeKg, 0, '구간의 변화');
  close(trend.periods[0].perWeekKg, 0, '주당 변화');
  close(trend.changeKg, 0, '전체 변화');
});

// ---------- 투약 전 ----------

test('투약 전 구간은 28일 안의 첫 측정에서 첫 투약일까지다', () => {
  // D(3) → D(28)은 25일: 3.57주라 4주, −1.0 ÷ (25/7) = −0.28.
  fields(main().before, {
    before: true, mg: null, dose: null, fromDate: D(3), toDate: D(28), current: false, shade: false,
    weeks: 4, fromKg: 97, toKg: 96, changeKg: -1, perWeekKg: -0.28, stepPct: null,
  }, '투약 전');
});

test('투약 전 구간은 periods와 전체 변화에 넣지 않는다', () => {
  const trend = main();
  assert.ok(trend.periods.every((p) => p.before === false && p.mg !== null));
  assert.equal(trend.first.date, D(28));
});

test('투약 전: 정확히 28일 앞 측정은 쓰고 29일 앞은 쓰지 않는다', () => {
  const edge = build(shots([28, 5]), daily([-1, 99], [0, 97], [28, 96]), 28);
  fields(edge.before, { fromDate: D(0), fromKg: 97, weeks: 4 }, '28일 앞');
  const outside = build(shots([28, 5]), daily([-1, 99], [28, 96]), 28);
  assert.equal(outside.before, null, '29일 앞뿐이면 생략한다');
});

test('투약 전: 7일이면 보이고 6일이면 생략한다', () => {
  const seven = build(shots([28, 5]), daily([21, 97], [28, 96]), 28);
  fields(seven.before, { fromDate: D(21), weeks: 1, changeKg: -1, perWeekKg: null }, '7일');
  const six = build(shots([28, 5]), daily([22, 97], [28, 96]), 28);
  assert.equal(six.before, null, '6일');
});

test('투약 전: 첫 투약일에 쓸 측정이 없으면 끝 체중과 변화가 null이다', () => {
  const trend = build(shots([28, 5]), daily([10, 97], [40, 95]), 40);
  fields(trend.before, { fromKg: 97, toKg: null, changeKg: null, perWeekKg: null, weeks: 3 }, '투약 전');
});

test('투약 전의 주당 변화도 14일부터 나온다', () => {
  // 1.4 ÷ 2주 = 0.7
  close(build(shots([28, 5]), daily([14, 97.4], [28, 96]), 28).before?.perWeekKg, -0.7, '14일');
  close(build(shots([28, 5]), daily([15, 97.4], [28, 96]), 28).before?.perWeekKg, null, '13일');
});

// ---------- 주 수와 asOf ----------

test('현재 구간과 전체의 주 수는 7일을 채울 때마다 하나씩 는다', () => {
  for (const [day, weeks] of [[0, 1], [6, 1], [7, 2], [13, 2], [14, 3], [27, 4], [28, 5]]) {
    const trend = build(shots([0, 5]), daily([0, 90]), day);
    fields(trend, { weeksOnDose: weeks, weeksTotal: weeks }, `${day}일째`);
    close(trend.periods[0].weeks, weeks, `${day}일째 구간의 주 수`);
  }
});

test('끝난 구간의 주 수는 반올림하고 1보다 작아지지 않는다', () => {
  for (const [days, weeks] of [[2, 1], [10, 1], [11, 2], [17, 2], [18, 3], [28, 4]]) {
    const trend = build(shots([0, 2.5], [days, 5]), daily([0, 90], [days, 89]), days);
    close(trend.periods[0].weeks, weeks, `${days}일`);
  }
});

test('주 자료의 주 수: 현재 용량 4주째, 투약 14주째', () => {
  const trend = main();
  fields(trend, { asOf: D(120), weeksOnDose: 4, weeksTotal: 14 }, 'trend');
  assert.deepEqual(trend.periods.map((p) => p.weeks), [4, 4, 2, 4]);
});

test('주 수는 마지막 측정일이 아니라 asOf까지 센다', () => {
  fields(build(shots([0, 5]), daily([0, 90], [3, 89.5]), 22), { weeksOnDose: 4 }, 'trend');
});

test('해가 바뀌어도 날짜 차이가 맞다', () => {
  const trend = T.build({
    notes: [{ id: 1, date: '2030-12-30', content: '5mg' }],
    daily: [{ date: '2030-12-30', valueKg: 90 }, { date: '2031-01-02', valueKg: 89 }], today: '2031-01-06',
  });
  fields(trend, { asOf: '2031-01-06', weeksOnDose: 2 }, 'trend');
});

test('asOf는 오늘과 daily 마지막 날짜 중 늦은 쪽이다(값이 없는 날도 센다)', () => {
  const notes = shots([0, 5]);
  assert.equal(build(notes, daily([0, 90], [3, 89]), 10).asOf, D(10), '오늘이 늦다');
  assert.equal(build(notes, daily([0, 90], [12, 89]), 10).asOf, D(12), '측정이 늦다');
  assert.equal(build(notes, daily([0, 90], [12, 89], [15, null]), 10).asOf, D(15), '값이 없는 날이 가장 늦다');
});

test('today가 자료보다 한참 앞이어도 daily 마지막 날짜까지의 투약을 센다', () => {
  const trend = T.build({ notes: shots([0, 2.5], [7, 5], [15, 7.5]), daily: daily([0, 90], [7, 89], [14, 88]), today: '2029-06-01' });
  assert.ok(trend, 'build가 null을 돌려줬다');
  assert.deepEqual(trend.periods.map((p) => p.mg), [2.5, 5]);
  assert.equal(trend.periods[1].toDate, D(14));
});

test('isNow는 마지막 측정이 asOf에서 3일 이내일 때만 참이다', () => {
  const notes = shots([0, 5]);
  const measured = daily([0, 90], [10, 89]);
  assert.equal(build(notes, measured, 10).last.isNow, true, '당일');
  assert.equal(build(notes, measured, 13).last.isNow, true, '3일');
  assert.equal(build(notes, measured, 14).last.isNow, false, '4일');
});

// ---------- 주당 변화 ----------

test('끝난 구간의 주당 변화', () => {
  const { periods } = main();
  close(periods[0].perWeekKg, -0.8, '−3.2 kg, 28일');
  close(periods[1].perWeekKg, -0.65, '−2.6 kg, 28일');
  close(periods[2].perWeekKg, -0.6, '−1.2 kg, 14일');
});

test('현재 구간의 주당 변화는 마지막 측정일까지의 일수로 나눈다', () => {
  // D(98) → D(119)는 21일이다. asOf(D(120))까지 세면 22일이 된다.
  close(main().periods[3].perWeekKg, -0.2, '−0.6 kg, 21일');
});

test('끝난 구간은 14일부터 주당 변화가 나온다', () => {
  close(build(shots([0, 2.5], [14, 5]), daily([0, 90], [14, 89]), 14).periods[0].perWeekKg, -0.5, '14일');
  close(build(shots([0, 2.5], [13, 5]), daily([0, 90], [13, 89]), 13).periods[0].perWeekKg, null, '13일');
});

test('현재 구간의 14일은 마지막 측정일로 따진다', () => {
  close(build(shots([0, 5]), daily([0, 90], [14, 89]), 20).periods[0].perWeekKg, -0.5, '14일째 측정');
  close(build(shots([0, 5]), daily([0, 90], [13, 89]), 20).periods[0].perWeekKg, null, '13일째 측정');
});

test('주당 변화는 반올림하지 않는다', () => {
  // −1.0 kg, 17일: −7/17 = −0.41176470588…
  const value = build(shots([0, 2.5], [17, 5]), daily([0, 90], [17, 89]), 17).periods[0].perWeekKg;
  assert.ok(Math.abs(value + 0.4117647059) < 1e-8, `주당 변화 ${value}`);
});

// ---------- 선과 점 ----------

test('선은 투약일마다 한 점이고 마지막 측정을 붙인다', () => {
  points(main().line, [
    [28, 96, '2.5mg', 1], [35, 95.2, '2.5mg', 2], [42, 94.1, '2.5mg', 3], [49, 93.5, '2.5mg', 4],
    [56, 92.8, '5mg', 1], [63, 92, '5mg', 2], [70, 91.4, '5mg', 3], [77, 90.9, '5mg', 4],
    [84, 90.2, '7.5mg', 1], [91, 89.6, '7.5mg', 2],
    [98, 89, '5mg', 1], [105, 89.3, '5mg', 2], [112, 88.7, '5mg', 3],
    [119, 88.4, '5mg', 4],
  ], '선');
});

test('다른 날 점은 축 안의 나머지 측정이고 투약 전 점은 용량과 주차가 null이다', () => {
  points(main().dots, [[3, 97, null, null], [10, 96.4, null, null], [60, 92.5, '5mg', 1]], '다른 날 점');
});

test('선과 다른 날 점에 같은 측정이 두 번 들어가지 않는다', () => {
  const trend = main();
  const dates = [...trend.line, ...trend.dots].map((p) => p.date);
  assert.equal(new Set(dates).size, dates.length);
  // 측정 18개 가운데 축보다 앞선 D(−2)만 빠진다.
  assert.equal(dates.length, 17);
});

test('마지막 측정이 투약일의 점이면 다시 붙이지 않는다', () => {
  points(build(shots([0, 5], [7, 5]), daily([0, 90], [7, 89]), 8).line, [[0, 90, '5mg', 1], [7, 89, '5mg', 2]], '투약일에 잼');
  points(build(shots([0, 5], [7, 5]), daily([0, 90], [6, 89]), 8).line, [[0, 90, '5mg', 1], [6, 89, '5mg', 2]], '하루 앞에 잼');
});

test('투약 점의 주차는 측정일이 아니라 투약일로 센다', () => {
  // D(13)은 1회차에서 13일(2주차)이지만 D(14) 투약의 점이라 3주차다. D(15)는 붙인 마지막 점이라 그날로 센다.
  points(build(shots([0, 5], [14, 5]), daily([0, 90], [13, 88], [15, 87.8]), 15).line,
    [[0, 90, '5mg', 1], [13, 88, '5mg', 3], [15, 87.8, '5mg', 3]], '선');
});

test('측정이 없는 투약일은 선에서 건너뛴다', () => {
  points(build(shots([0, 5], [7, 5], [14, 5]), daily([0, 90], [14, 88]), 14).line,
    [[0, 90, '5mg', 1], [14, 88, '5mg', 3]], '선');
});

test('투약 두 번이 같은 측정을 쓰면 점은 하나이고 나중 투약의 용량과 주차를 쓴다', () => {
  // D(0)과 D(2) 모두 D(1)의 측정이 가장 가깝다.
  const trend = build(shots([0, 2.5], [2, 5]), daily([1, 80], [10, 79]), 10);
  points(trend.line, [[1, 80, '5mg', 1], [10, 79, '5mg', 2]], '선');
  fields(trend.periods[0], { fromKg: 80, toKg: 80, changeKg: null, weeks: 1 }, '2.5mg');
  fields(trend.periods[1], { fromKg: 80, toKg: 79, changeKg: -1 }, '5mg');
});

test('다른 날 점의 용량과 주차는 그 날짜가 든 구간을 따른다', () => {
  const trend = build(shots([0, 2.5], [28, 5]),
    daily([0, 90], [6, 89.5], [7, 89.4], [27, 88], [28, 87.9], [29, 87.8], [36, 87]), 36);
  points(trend.dots, [
    [6, 89.5, '2.5mg', 1], [7, 89.4, '2.5mg', 2], [27, 88, '2.5mg', 4], [29, 87.8, '5mg', 1],
  ], '다른 날 점');
});

test('첫 투약 전에 잰 값을 첫 점으로 쓰면 그 점은 첫 투약의 용량과 1주차다', () => {
  const trend = build(shots([28, 5]), daily([0, 97], [26, 96], [40, 95]), 40);
  points(trend.line, [[26, 96, '5mg', 1], [40, 95, '5mg', 2]], '선');
  points(trend.dots, [[0, 97, null, null]], '다른 날 점');
  fields(trend.before, { fromDate: D(0), toDate: D(28), toKg: 96, changeKg: -1 }, '투약 전');
});

// ---------- 가로축과 세로 범위 ----------

test('축은 투약 전 시작부터 asOf까지이고 범위는 그린 점만 센다', () => {
  // D(−2)의 99.0은 축 밖이라 최댓값이 아니다.
  fields(main().axis, { fromDate: D(3), toDate: D(120), minKg: 88.4, maxKg: 97 }, '축');
});

test('투약 전 구간을 생략하면 축은 첫 투약일에서 시작하고 그 앞 측정은 뺀다', () => {
  const trend = build(shots([28, 5]), daily([23, 97], [28, 96], [35, 95]), 40);
  fields(trend.axis, { fromDate: D(28), toDate: D(40), minKg: 95, maxKg: 96 }, '축');
  points(trend.dots, [], '다른 날 점');
});

test('투약 전 구간이 없고 첫 점이 투약일보다 앞이면 축은 첫 점에서 시작한다', () => {
  const trend = build(shots([28, 5]), daily([22, 98], [25, 97], [27, 96], [35, 95]), 35);
  assert.equal(trend.before, null);
  fields(trend.axis, { fromDate: D(27), minKg: 95, maxKg: 96 }, '축');
  points(trend.dots, [], '다른 날 점');
});

test('범위에는 선 밖의 다른 날 점도 들어간다', () => {
  fields(build(shots([0, 5]), daily([0, 90], [5, 91.2], [9, 87.6], [14, 89]), 14).axis, { minKg: 87.6, maxKg: 91.2 }, '축');
});

// ---------- 큰 글씨 ----------

test('제목 줄과 큰 글씨: 감소', () => {
  const text = headlineOf(main());
  assert.equal(text.now, '5mg 4주째 · 투약 14주째');
  assert.equal(text.total, '96.0 → 88.4 kg');
  assert.equal(text.change, '−7.6 kg (−7.9%)');
});

test('큰 글씨: 증가에는 +를 붙인다', () => {
  // 1.2 ÷ 80 = 1.5%
  const text = headlineOf(build(shots([0, 5]), daily([0, 80], [14, 81.2]), 14));
  assert.equal(text.total, '80.0 → 81.2 kg');
  assert.equal(text.change, '+1.2 kg (+1.5%)');
});

test('큰 글씨: 변화가 0이면 부호가 없다', () => {
  const text = headlineOf(build(shots([0, 5]), daily([0, 80.04], [14, 79.96]), 14));
  assert.equal(text.total, '80.0 → 80.0 kg');
  assert.equal(text.change, '0.0 kg (0.0%)');
});

test('큰 글씨: 점이 하나면 그 값만 쓰고 변화는 빈 글자다', () => {
  const text = headlineOf(build(shots([0, 2.5]), daily([0, 72.5]), 0));
  assert.equal(text.now, '2.5mg 1주째 · 투약 1주째');
  assert.equal(text.total, '72.5 kg');
  assert.equal(text.change, '');
});

test('요약 문장에 용량과 체중이 들어가고 빈 값이 새지 않는다', () => {
  const many = headlineOf(main()).aria;
  for (const part of ['5mg', '96.0', '88.4']) assert.ok(many.includes(part), `${part}이 없다: ${many}`);
  const one = headlineOf(build(shots([0, 2.5]), daily([0, 72.5]), 0)).aria;
  for (const part of ['2.5mg', '72.5']) assert.ok(one.includes(part), `${part}이 없다: ${one}`);
  for (const aria of [many, one]) assert.doesNotMatch(aria, /null|undefined|NaN/);
});

// ---------- 구간 목록의 글자 ----------

const PERIOD = {
  before: false, mg: 5, dose: '5mg', fromDate: D(0), toDate: D(56), current: false, shade: true, weeks: 8,
  fromKg: 89.2, toKg: 83.3, changeKg: -5.9, perWeekKg: -0.7375, stepPct: 100,
};
const TEXT_CASES = [
  ['감소', {}, { name: '5mg', span: '8주 · 89.2 → 83.3 kg', change: '−5.9 kg', perWeek: '주당 −0.74' }],
  ['증가', { fromKg: 80, toKg: 80.8, changeKg: 0.8, perWeekKg: 0.1 },
    { name: '5mg', span: '8주 · 80.0 → 80.8 kg', change: '+0.8 kg', perWeek: '주당 +0.10' }],
  ['변화 0', { fromKg: 80, toKg: 80, changeKg: 0, perWeekKg: 0 },
    { name: '5mg', span: '8주 · 80.0 → 80.0 kg', change: '0.0 kg', perWeek: '주당 0.00' }],
  ['주당 변화가 반올림해 0(감소)', { weeks: 30, fromKg: 80, toKg: 79.9, changeKg: -0.1, perWeekKg: -0.1 / 30 },
    { name: '5mg', span: '30주 · 80.0 → 79.9 kg', change: '−0.1 kg', perWeek: '주당 0.00' }],
  ['주당 변화가 반올림해 0(증가)', { weeks: 30, fromKg: 80, toKg: 80.1, changeKg: 0.1, perWeekKg: 0.1 / 30 },
    { name: '5mg', span: '30주 · 80.0 → 80.1 kg', change: '+0.1 kg', perWeek: '주당 0.00' }],
  ['14일 미만', { weeks: 1, perWeekKg: null },
    { name: '5mg', span: '1주 · 89.2 → 83.3 kg', change: '−5.9 kg', perWeek: '' }],
  ['투약 전', { before: true, mg: null, dose: null, shade: false, stepPct: null, weeks: 4, fromKg: 97, toKg: 96, changeKg: -1, perWeekKg: -0.28 },
    { name: '투약 전', span: '4주 · 97.0 → 96.0 kg', change: '−1.0 kg', perWeek: '주당 −0.28' }],
  ['현재 구간도 "N주"', { current: true, weeks: 3 },
    { name: '5mg', span: '3주 · 89.2 → 83.3 kg', change: '−5.9 kg', perWeek: '주당 −0.74' }],
  ['시작 체중 없음', { weeks: 4, fromKg: null, changeKg: null, perWeekKg: null },
    { name: '5mg', span: '4주 · – → 83.3 kg', change: '', perWeek: '' }],
  ['끝 체중 없음', { weeks: 4, toKg: null, changeKg: null, perWeekKg: null },
    { name: '5mg', span: '4주 · 89.2 → – kg', change: '', perWeek: '' }],
  ['둘 다 없음', { weeks: 4, fromKg: null, toKg: null, changeKg: null, perWeekKg: null },
    { name: '5mg', span: '4주 · 측정 없음', change: '', perWeek: '' }],
  ['시작과 끝이 같은 측정', { current: true, weeks: 1, fromKg: 72.5, toKg: 72.5, changeKg: null, perWeekKg: null },
    { name: '5mg', span: '1주 · 72.5 kg', change: '', perWeek: '' }],
];
for (const [name, change, want] of TEXT_CASES) {
  test(`구간 글자: ${name}`, () => {
    fields(textOf({ ...PERIOD, ...change }), want, '글자');
  });
}

test('build가 만든 구간을 그대로 글자로 바꾼다', () => {
  const trend = main();
  fields(textOf(trend.before), { name: '투약 전', span: '4주 · 97.0 → 96.0 kg', change: '−1.0 kg', perWeek: '주당 −0.28' }, '투약 전');
  fields(textOf(trend.periods[2]), { name: '7.5mg', span: '2주 · 90.2 → 89.0 kg', change: '−1.2 kg', perWeek: '주당 −0.60' }, '7.5mg');
  fields(textOf(trend.periods[3]), { name: '5mg', span: '4주 · 89.0 → 88.4 kg', change: '−0.6 kg', perWeek: '주당 −0.20' }, '현재 5mg');
});

// ---------- 끝자리 반올림 ----------

// 기대값은 정수로만 계산한다. 분자 ÷ 분모를 반올림하고(절반은 올림) 소수점을 글자로 넣는다.
function decimal(top, bottom, digits) {
  const n = Math.floor((top * 2 + bottom) / (bottom * 2));
  const text = String(n).padStart(digits + 1, '0');
  return `${text.slice(0, -digits)}.${text.slice(-digits)}`;
}

test('주당 변화의 끝자리: 4주에 0.1~5.0 kg, 감소와 증가', () => {
  // 손으로 계산한 값: 0.3 ÷ 4 = 0.075, 1.9 ÷ 4 = 0.475
  assert.equal(decimal(30, 4, 2), '0.08');
  assert.equal(decimal(190, 4, 2), '0.48');
  for (let tenths = 1; tenths <= 50; tenths += 1) {
    // tenths ÷ 10 ÷ 4주를 0.01 kg 단위로 쓰면 tenths × 10 ÷ 4다.
    const want = decimal(tenths * 10, 4, 2);
    for (const [sign, end] of [['−', 900 - tenths], ['+', 900 + tenths]]) {
      const trend = build(shots([0, 2.5], [28, 5]), daily([0, 90], [28, end / 10]), 28);
      assert.equal(textOf(trend.periods[0]).perWeek, `주당 ${sign}${want}`, `${sign}${tenths / 10} kg`);
    }
  }
});

test('주당 변화의 끝자리: 0.005는 올리고 그보다 작으면 부호 없는 0이다', () => {
  for (const [perWeekKg, want] of [[-0.075, '주당 −0.08'], [0.075, '주당 +0.08'], [-0.475, '주당 −0.48'], [-0.4749, '주당 −0.47'],
    [-1.005, '주당 −1.01'], [-0.005, '주당 −0.01'], [-0.0049, '주당 0.00'], [0.0049, '주당 0.00']]) {
    assert.equal(textOf({ ...PERIOD, perWeekKg }).perWeek, want, String(perWeekKg));
  }
});

test('변화율의 끝자리: 화면의 글자와 요약 문장이 같다', () => {
  // 0.7 ÷ 40 = 1.75%. 첫 체중 40 kg에서 0.1~20.0 kg이 바뀌는 경우를 모두 본다.
  for (let tenths = 1; tenths <= 200; tenths += 1) {
    const kg = decimal(tenths, 1, 1);
    const pct = decimal(tenths * 1000, 400, 1);
    for (const [sign, end, word] of [['−', 400 - tenths, '줄었습니다'], ['+', 400 + tenths, '늘었습니다']]) {
      const text = headlineOf(build(shots([0, 5]), daily([0, 40], [14, end / 10]), 14));
      assert.equal(text.change, `${sign}${kg} kg (${sign}${pct}%)`);
      assert.ok(text.aria.endsWith(`으로 ${kg} kg(${pct}%) ${word}.`), text.aria);
    }
  }
});

// ---------- 세로축 ----------

function scale(minKg, maxKg, height, want) {
  const y = T.yScale(minKg, maxKg, height);
  assert.ok(y, 'yScale이 값을 돌려주지 않았다');
  close(y.max, want.max, 'max');
  close(y.min, want.min, 'min');
  close(y.step, want.step, 'step');
  assert.equal(y.ticks.length, want.ticks.length, `눈금 수: ${y.ticks}`);
  want.ticks.forEach((tick, i) => close(y.ticks[i], tick, `눈금 ${i + 1}`));
}

// 높이 248px에서 위 22px, 아래 26px을 빼면 200px이다.
test('세로축: 위 22px과 아래 26px을 비운다', () => {
  // 200px에 8 kg이면 1px이 0.04 kg. 위 0.88, 아래 1.04.
  scale(80, 88, 248, { max: 88.88, min: 78.96, step: 2, ticks: [80, 82, 84, 86, 88] });
});

test('세로축: 높이가 달라도 여백은 px로 같다', () => {
  // 100px에 8 kg이면 1px이 0.08 kg. 위 1.76, 아래 2.08.
  scale(80, 88, 148, { max: 89.76, min: 77.92, step: 2, ticks: [78, 80, 82, 84, 86, 88] });
});

test('세로축: 폭이 2 kg보다 좁으면 가운데를 지키고 2 kg로 벌린다', () => {
  scale(80.4, 80.6, 248, { max: 81.72, min: 79.24, step: 0.5, ticks: [79.5, 80, 80.5, 81, 81.5] });
});

test('세로축: 값이 하나뿐이어도 2 kg 폭이다', () => {
  scale(72.5, 72.5, 248, { max: 73.72, min: 71.24, step: 0.5, ticks: [71.5, 72, 72.5, 73, 73.5] });
});

test('세로축: 폭이 딱 2 kg면 벌리지 않는다', () => {
  scale(80, 82, 248, { max: 82.22, min: 79.74, step: 0.5, ticks: [80, 80.5, 81, 81.5, 82] });
});

test('세로축: 눈금 간격 1, 5, 10', () => {
  scale(80, 85, 248, { max: 85.55, min: 79.35, step: 1, ticks: [80, 81, 82, 83, 84, 85] });
  scale(60, 80, 248, { max: 82.2, min: 57.4, step: 5, ticks: [60, 65, 70, 75, 80] });
  scale(60, 120, 248, { max: 126.6, min: 52.2, step: 10, ticks: [60, 70, 80, 90, 100, 110, 120] });
});

test('세로축: 전체 폭이 간격의 7.5배면 그 간격을 쓰고 넘으면 다음 간격을 쓴다', () => {
  // 높이 240px이면 192px에 6 kg: 1px이 0.03125 kg, 전체 7.5 kg.
  scale(80, 86, 240, { max: 86.6875, min: 79.1875, step: 1, ticks: [80, 81, 82, 83, 84, 85, 86] });
  // 6.72 kg이면 1px이 0.035 kg, 전체 8.4 kg.
  scale(80, 86.72, 240, { max: 87.49, min: 79.09, step: 2, ticks: [80, 82, 84, 86] });
});

test('세로축: 10으로도 선이 많으면 10을 쓴다', () => {
  scale(40, 160, 248, {
    max: 173.2, min: 24.4, step: 10, ticks: [30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170],
  });
});

// ---------- 띠 위의 용량 글자 ----------

// 현재 글자는 40px, 나머지는 30px이라고 정한다.
const widthOf = (text, current) => (current ? 40 : 30);
const band = (x, w, text, current = false) => ({ x, w, text, current });
function labels(bands, right, want) {
  const got = T.bandLabels(bands, widthOf, right);
  assert.deepEqual(got.map((l) => l.index), want.map(([index]) => index), '이름표를 쓰는 띠');
  want.forEach(([index, x], i) => close(got[i].x, x, `띠 ${index}의 이름표 가운데`));
}

test('띠 이름표: 넓은 띠는 가운데에 쓰고 좁은 띠는 뺀다', () => {
  labels([band(0, 100, '투약 전'), band(100, 60, '2.5mg'), band(160, 30, '5mg'), band(190, 110, '7.5mg', true)], 300,
    [[0, 50], [1, 130], [3, 245]]);
});

test('띠 이름표: 글자보다 8px 넓은 띠부터 쓴다', () => {
  labels([band(0, 38, '2.5mg'), band(38, 262, '5mg', true)], 300, [[0, 19], [1, 169]]);
  labels([band(0, 37, '2.5mg'), band(37, 263, '5mg', true)], 300, [[1, 168.5]]);
});

test('띠 이름표: 현재 용량은 띠가 좁아도 쓰고 오른쪽 끝을 넘지 않게 민다', () => {
  // 가운데는 295지만 40px 글자의 오른쪽 끝이 300이 되도록 280으로 민다.
  labels([band(0, 290, '2.5mg'), band(290, 10, '5mg', true)], 300, [[0, 145], [1, 280]]);
});

test('띠 이름표: 왼쪽 끝은 첫 띠의 시작이다', () => {
  labels([band(20, 10, '5mg', true)], 300, [[0, 40]]);
});

test('띠 이름표: 민 현재 이름표와 6px보다 가까워지는 글자는 뺀다', () => {
  // 현재 이름표는 260~300. 앞 글자의 오른쪽 끝은 254까지다.
  labels([band(0, 194, '2.5mg'), band(194, 90, '5mg'), band(284, 16, '7.5mg', true)], 300, [[0, 97], [1, 239], [2, 280]]);
  labels([band(0, 196, '2.5mg'), band(196, 90, '5mg'), band(286, 14, '7.5mg', true)], 300, [[0, 98], [2, 280]]);
});

// ---------- 값 이름표의 위아래 ----------

const SIDE_CASES = [
  ['내려가는 선', [90, 89, 88], 'above', 'below'],
  ['올라가는 선', [88, 89, 90], 'below', 'above'],
  ['같은 값', [90, 90], 'above', 'below'],
  ['양끝이 아니라 바로 옆 점과 비교한다(전체는 감소)', [90, 91, 85, 86], 'below', 'above'],
  ['양끝이 아니라 바로 옆 점과 비교한다(전체는 증가)', [85, 84, 91, 90], 'above', 'below'],
  ['점이 하나', [90], 'above', 'above'],
];
for (const [name, kgs, first, last] of SIDE_CASES) {
  test(`값 이름표 자리: ${name}`, () => {
    const line = kgs.map((kg, i) => ({ date: D(i * 7), kg, dose: '5mg', week: i + 1 }));
    fields(T.labelSides(line), { first, last }, '자리');
  });
}
