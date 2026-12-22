// 비공개 기록(private-log.js)의 복호화와 글자. 파이썬(private_log.encrypt)이 만든 픽스처를 WebCrypto로 푼다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

const SOURCE = readFileSync(new URL('../garmin-weight/private-log.js', import.meta.url), 'utf8');
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/garmin_private_log.json', import.meta.url), 'utf8'));
// document가 없으면 화면 부분은 건너뛰고 순수 함수만 내놓는다.
const context = vm.createContext({
  window: {}, globalThis: {}, crypto: webcrypto, atob, TextEncoder, TextDecoder, Uint8Array, Date, Number, String, JSON, Error,
  Math, Map, Set, Array, Object,
});
context.globalThis = context;
// 주간 감량률의 계산과 기준은 app.helpers.js에 있다. 화면에서도 그 파일이 먼저 실행된다.
vm.runInContext(readFileSync(new URL('../garmin-weight/app.helpers.js', import.meta.url), 'utf8'), context);
// 메모에서 용량을 읽는 일과 용량별 추세는 dose-trend.js에 있다.
vm.runInContext(readFileSync(new URL('../garmin-weight/dose-trend.js', import.meta.url), 'utf8'), context);
vm.runInContext(SOURCE, context);
const { decryptEnvelope, doseOf, noteClicksOf, fmtNoteDate, fmtDose, parseSettings, parseInbody, splitNotes, clicksFor, penFor, analyzeInbody, analyze, RULES,
  penUsage, nextDoseOf, sinceStart, parseInbodyFile, mergeInbody, inbodyOf } = context.window.GWPrivateLog;
const plain = (value) => JSON.parse(JSON.stringify(value));

test('파이썬이 암호화한 기록을 같은 비밀번호로 푼다', async () => {
  const payload = await decryptEnvelope(FIXTURE.envelope, FIXTURE.passphrase, webcrypto.subtle);
  assert.deepEqual(JSON.parse(JSON.stringify(payload)), FIXTURE.payload);
});

test('틀린 비밀번호와 모르는 형식은 다른 오류다', async () => {
  await assert.rejects(decryptEnvelope(FIXTURE.envelope, 'wrong', webcrypto.subtle), { message: 'key' });
  await assert.rejects(decryptEnvelope({ ...FIXTURE.envelope, v: 2 }, FIXTURE.passphrase, webcrypto.subtle), { message: 'format' });
  await assert.rejects(decryptEnvelope({ ...FIXTURE.envelope, iterations: 1000 }, FIXTURE.passphrase, webcrypto.subtle), { message: 'format' });
  await assert.rejects(decryptEnvelope(FIXTURE.envelope, FIXTURE.passphrase, null), { message: 'unsupported' });
});

test('제목이나 참고에서 용량을 꺼낸다', () => {
  assert.equal(doseOf({ title: '메모', content: '2.5mg 왼쪽' }), 2.5);
  assert.equal(doseOf({ title: '메모 5 mg', content: '' }), 5);
  assert.equal(doseOf({ title: '메모', content: '7,5MG' }), 7.5);
  assert.equal(doseOf({ title: '메모', content: '왼쪽 복부' }), null);
  assert.equal(doseOf({ title: '메모', content: '5mgx' }), null);
  assert.equal(doseOf(null), null);
});

test('날짜에 요일을 붙인다', () => {
  assert.equal(fmtNoteDate('2026-12-02'), '2026.12.02 (수)');
  assert.equal(fmtNoteDate('2030-01-08'), '2030.01.08 (화)');
});

// ---------- 용량 분석 ----------
const START = Date.UTC(2030, 0, 1);
const iso = (i) => new Date(START + i * 86400000).toISOString().slice(0, 10);

// days일 동안의 요약. trend(i)는 i번째 날의 추세값, measured(i)가 참인 날만 측정이 있다.
function summaryOf(days, trend, measured = () => true) {
  const daily = [];
  const ewma = [];
  for (let i = 0; i < days; i += 1) {
    daily.push({ date: iso(i), valueKg: measured(i) ? trend(i) : null });
    ewma.push({ date: iso(i), valueKg: trend(i) });
  }
  return { series: { daily, ewma } };
}

const SETTINGS = { id: 900, date: iso(0), title: '설정', content: '단계: 2.5, 3.0, 3.5, 4.0, 5.0\n펜: 20mg' };
const weekly = (mg, fromDay, toDay, content = '') => {
  const notes = [];
  for (let d = fromDay; d <= toDay; d += 7) notes.push({ id: d + 1, date: iso(d), title: '메모', content: `${mg}mg ${content}`.trim() });
  return notes;
};
// 처음 30일은 주 0.8%씩 빠지다가 그 뒤로 평평하다.
const plateauTrend = (i) => 90 * Math.pow(1 - 0.008, Math.min(i, 30) / 7);

test('정체·용량 4주·감량 속도·측정이 모두 맞으면 증량을 고려하고 다음 칸과 클릭 수를 보여 준다', () => {
  const a = plain(analyze(summaryOf(60, plateauTrend), [SETTINGS, ...weekly(2.5, 0, 56)]));
  assert.equal(a.current.mg, 2.5);
  assert.ok(a.weeksOnDose >= 4);
  assert.equal(a.plateau, true);
  assert.deepEqual(a.checks.map((c) => c.ok), [true, true, true, true]);
  assert.equal(a.consider, true);
  assert.equal(a.next.mg, 3);
  assert.equal(a.next.pen.clicks, 36);
  assert.ok(Math.abs(a.next.pen.mgActual - 3) < 1e-9);
  assert.equal(a.currentClicks.clicks, 30);
  // 설정 메모는 투약 기록이 아니다.
  assert.equal(a.doses.length, 9);
});

test('감량이 주 1%를 넘으면 경고하고 증량을 고려하지 않는다', () => {
  const fast = (i) => 90 * Math.pow(1 - 0.012, i / 7);
  const a = plain(analyze(summaryOf(60, fast), [SETTINGS, ...weekly(2.5, 0, 56)]));
  assert.equal(a.tooFast, true);
  assert.equal(a.plateau, false);
  assert.equal(a.consider, false);
  assert.ok(Math.abs(a.losses[0] - 1.2) < 0.01);
});

test('측정이 주 3회에 못 미치면 정체를 판단하지 않는다', () => {
  const a = plain(analyze(summaryOf(60, plateauTrend, (i) => i < 50 || i % 4 === 0), [SETTINGS, ...weekly(2.5, 0, 56)]));
  assert.equal(a.measuredEnough, false);
  assert.equal(a.plateau, null);
  assert.equal(a.consider, false);
});

test('용량을 바꾼 지 4주가 안 됐으면 기다린다. 구간마다 증량 폭을 적는다', () => {
  const notes = [SETTINGS, ...weekly(2.5, 0, 42), ...weekly(3, 49, 56, '메스꺼움 조금')];
  const a = plain(analyze(summaryOf(60, plateauTrend), notes));
  assert.equal(a.current.mg, 3);
  assert.ok(a.weeksOnDose < 4);
  assert.equal(a.checks.find((c) => c.key === 'weeks').ok, false);
  assert.equal(a.consider, false);
  assert.deepEqual(a.periods.map((p) => [p.mg, p.stepPct === null ? null : Math.round(p.stepPct)]), [[2.5, null], [3, 20]]);
  assert.ok(a.periods[0].weeklyLossPct > 0);
});

test('다음 칸이 펜의 1회 용량보다 크면 펜을 바꿔야 한다. 마지막 칸이면 다음이 없다', () => {
  const over = { ...SETTINGS, content: '단계: 2.5, 5, 6\n펜: 20mg' };
  let a = plain(analyze(summaryOf(60, plateauTrend), [over, ...weekly(5, 0, 56)]));
  assert.equal(a.next.mg, 6);
  assert.equal(a.next.pen.overPen, true);
  const top = { ...SETTINGS, content: '단계: 2.5, 5\n펜: 20mg' };
  a = plain(analyze(summaryOf(60, plateauTrend), [top, ...weekly(5, 0, 56)]));
  assert.deepEqual(a.next, { mg: null, atTop: true });
  a = plain(analyze(summaryOf(60, plateauTrend), weekly(2.5, 0, 56)));
  assert.equal(a.next, null, 'no settings note: no next step');
  assert.equal(a.consider, true);
});

test('설정 메모 읽기', () => {
  assert.deepEqual(plain(parseSettings({ date: '2030-01-01', content: '단계: 3.0mg, 2.5, 3,5 , 2.5\n펜：40 mg' })),
    { date: '2030-01-01', steps: [2.5, 3, 3.5], penTotalMg: 40, clicksPerDose: 60, penProblem: null });
  assert.match(parseSettings({ date: '2030-01-01', content: '펜: 5mg' }).penProblem, /10, 20, 30, 40/);
  assert.match(parseSettings({ date: '2030-01-01', content: '펜: 1회분 = 7.5mg = 50클릭' }).penProblem, /60클릭/);
  assert.equal(parseSettings({ date: '2030-01-01', content: '2.5mg 왼쪽 복부' }), null);
});

test('클릭 수: 1회분 60클릭, 펜당 4회분, 반올림, 1회 용량을 넘으면 펜 변경', () => {
  const pen20 = penFor({ penTotalMg: 20 });
  assert.equal(clicksFor(3.75, pen20).clicks, 45);
  assert.equal(clicksFor(5, pen20).clicks, 60);
  assert.equal(clicksFor(5.1, pen20).overPen, true);
  assert.equal(clicksFor(1.25, penFor({ penTotalMg: 10 })).clicks, 30);
  assert.equal(clicksFor(3, null), null);
  assert.equal(fmtDose(3.75), '3.75mg');
  assert.equal(fmtDose(3), '3mg');
  assert.deepEqual(plain(RULES), { fastPct: 1, plateauPct: 0.25, plateauWeeks: 3, minWeeksOnDose: 4, minWeighInsPerWeek: 3 });
});

test('투약 줄과 설정 줄이 한 메모에 있어도 둘 다 읽는다(사용자가 쓰는 형식)', () => {
  const note = { id: 1, date: '2030-01-08', title: '메모', content: '2.5mg/20클릭/왼\n단계: 2.5, 3.5, 5.0, 6.0, 7.5, 10.0\n펜: 1회분 = 7.5mg = 60클릭' };
  assert.equal(doseOf(note), 2.5);
  assert.equal(noteClicksOf(note), 20);
  const { settings, doses } = plain(splitNotes([note]));
  assert.deepEqual(settings.steps, [2.5, 3.5, 5, 6, 7.5, 10]);
  assert.equal(settings.penTotalMg, 30);
  assert.equal(settings.penProblem, null);
  assert.deepEqual(doses.map((d) => [d.mg, d.clicks]), [[2.5, 20]]);
  // 7.5mg 펜(30mg): 클릭당 0.125mg. 메모에 적은 20클릭이 계산과 같다.
  const pen = penFor(settings);
  assert.equal(clicksFor(2.5, pen).clicks, 20);
  assert.equal(clicksFor(3.5, pen).clicks, 28);
  assert.equal(clicksFor(6, pen).clicks, 48);
  assert.equal(clicksFor(10, pen).overPen, true);
  // 설정 줄의 숫자(단계표의 10.0mg 등)를 투약 용량으로 읽지 않는다.
  assert.equal(doseOf({ content: '단계: 2.5, 3.5\n펜: 1회분 = 7.5mg = 60클릭' }), null);
});

// ---------- 다음 투약일, 펜 사용량, 첫 투약 뒤의 변화 ----------
const dayNumber = (isoDate) => Date.parse(`${isoDate}T00:00:00Z`) / 86400000;
const USER_SETTINGS = '단계: 2.5, 3.5, 5.0, 6.0, 7.5, 10.0\n펜: 1회분 = 7.5mg = 60클릭';

test('다음 투약일은 마지막 투약 7일 뒤다', () => {
  const { doses } = splitNotes(weekly(2.5, 0, 14));
  assert.deepEqual(plain(nextDoseOf(doses, dayNumber(iso(16)))), { date: iso(21), daysLeft: 5 });
  assert.equal(nextDoseOf(doses, dayNumber(iso(21))).daysLeft, 0);
  assert.equal(nextDoseOf(doses, dayNumber(iso(24))).daysLeft, -3);
  assert.equal(nextDoseOf([], dayNumber(iso(24))), null);
  // 분석은 오늘 날짜를 받아 같은 값을 낸다.
  const a = analyze(summaryOf(20, plateauTrend), weekly(2.5, 0, 14), iso(16));
  assert.deepEqual(plain(a.nextDose), { date: iso(21), daysLeft: 5 });
});

test('펜 사용량: 메모의 클릭 수를 더하고, 240클릭을 넘거나 새 펜이라고 적으면 새로 센다', () => {
  const note = (day, content) => ({ id: day + 1, date: iso(day), title: '메모', content });
  const notes = [note(0, `2.5mg/20클릭/왼\n${USER_SETTINGS}`), note(7, '2.5mg/20클릭/오'), note(14, '3.5mg/28클릭/왼')];
  const { settings, doses } = splitNotes(notes);
  const pen = penFor(settings);
  let usage = plain(penUsage(doses, pen, dayNumber(iso(16))));
  assert.deepEqual(usage, {
    startDate: iso(0), usedClicks: 68, doses: 3, startAssumed: true, remainingClicks: 172, dosesLeft: 6,
    daysOpen: 16, discardDate: iso(30), pastInUse: false,
  });
  // 첫 사용 뒤 30일이 지나면 표시한다.
  assert.equal(penUsage(doses, pen, dayNumber(iso(30))).pastInUse, false);
  assert.equal(penUsage(doses, pen, dayNumber(iso(31))).pastInUse, true);
  // "새 펜"이라고 적은 투약에서 새로 센다. 펜을 연 날이 메모로 확인된 것이다.
  const marked = splitNotes([...notes, note(21, '3.5mg/28클릭/오/새 펜')]).doses;
  usage = plain(penUsage(marked, pen, dayNumber(iso(22))));
  assert.deepEqual([usage.startDate, usage.usedClicks, usage.startAssumed, usage.daysOpen], [iso(21), 28, false, 1]);
  // 남은 클릭으로 맞출 수 없는 투약도 새 펜이다: 60클릭씩 네 번이면 다 쓴다.
  const full = splitNotes([note(0, `7.5mg/60클릭\n${USER_SETTINGS}`), note(7, '7.5mg'), note(14, '7.5mg'), note(21, '7.5mg'), note(28, '7.5mg')]).doses;
  usage = plain(penUsage(full, pen, dayNumber(iso(28))));
  assert.deepEqual([usage.startDate, usage.usedClicks, usage.remainingClicks, usage.dosesLeft], [iso(28), 60, 180, 3]);
  // 클릭 수를 메모에도 적지 않았고 펜 설정도 없으면 셀 수 없다.
  assert.equal(penUsage(splitNotes(weekly(2.5, 0, 14)).doses, null, dayNumber(iso(16))), null);
  assert.equal(penUsage([], pen, dayNumber(iso(16))), null);
});

test('첫 투약 뒤의 변화: 추세 체중과 근육량, 줄어든 체중 가운데 근육의 몫', () => {
  // 60일 동안 추세가 90kg에서 86kg으로 내려간다. 근육량은 사흘마다 재고 60kg에서 59.2kg으로 내려간다.
  const summary = summaryOf(60, (i) => 90 - (4 * i) / 59);
  summary.series.muscleMass = [];
  for (let i = 0; i < 60; i += 3) summary.series.muscleMass.push({ date: iso(i), valueKg: 60 - (0.8 * i) / 57 });
  const since = plain(sinceStart(splitNotes(weekly(2.5, 3, 52)).doses, summary, dayNumber(iso(59))));
  assert.equal(since.startDate, iso(3));
  assert.equal(since.days, 56);
  assert.ok(Math.abs(since.weightChangeKg - (-4 * 56) / 59) < 1e-9);
  assert.ok(Math.abs(since.muscleChangeKg - (-0.8 * 54) / 57) < 1e-9);  // 3일째와 57일째의 측정
  assert.ok(Math.abs(since.muscleSharePct - (since.muscleChangeKg / since.weightChangeKg) * 100) < 1e-9);
  // 근육량 계열이 없는 요약(예전 요약)과, 체중이 1kg도 안 줄었을 때.
  const bare = plain(sinceStart(splitNotes(weekly(2.5, 3, 52)).doses, summaryOf(60, (i) => 90 - (4 * i) / 59), dayNumber(iso(59))));
  assert.deepEqual([bare.muscleChangeKg, bare.muscleSharePct], [null, null]);
  const small = plain(sinceStart(splitNotes(weekly(2.5, 50, 52)).doses, summary, dayNumber(iso(59))));
  assert.ok(small.weightChangeKg > -1);
  assert.equal(small.muscleSharePct, null);
  // 투약한 날에는 아직 변화가 없다.
  assert.equal(sinceStart(splitNotes(weekly(2.5, 59, 59)).doses, summary, dayNumber(iso(59))), null);
});

// ---------- 인바디 체크포인트 (근손실 · 지방량) ----------
test('인바디 메모 파싱: 다양한 형식, 자동 역산, 무관한 메모 제외', () => {
  // 줄바꿈 형식
  const full = plain(parseInbody({
    id: 1, date: '2026-11-26', title: '인바디',
    content: '체중 84.0kg\n골격근 30.2kg\n체지방 30.1kg\n체지방률 35.9%\n내장지방 14',
  }));
  assert.deepEqual(
    [full.date, full.weightKg, full.skeletalMuscleKg, full.bodyFatKg, full.bodyFatPct, full.visceralFat],
    ['2026-11-26', 84, 30.2, 30.1, 35.9, 14],
  );

  // 한 줄 슬래시 구분 + 체지방량 생략 시 체중×체지방률로 자동 계산
  const derived = plain(parseInbody({
    id: 2, date: '2026-12-26', title: 'InBody Dial',
    content: '체중 80.0 / 골격근량 30.5kg / 체지방 32.5% / 내장 12',
  }));
  assert.deepEqual(
    [derived.weightKg, derived.skeletalMuscleKg, derived.bodyFatKg, derived.bodyFatPct, derived.visceralFat],
    [80, 30.5, 26, 32.5, 12],
  );

  // 인바디 키워드가 없어도 체성분 항목이 2개 이상이면 읽는다. 내장지방은 체지방량으로 오인하지 않는다.
  const noKeyword = plain(parseInbody({
    id: 3, date: '2026-12-30', title: '체성분',
    content: '골격근 31,0kg, 체지방량 25,0kg, 내장지방 11',
  }));
  assert.deepEqual(
    [noKeyword.skeletalMuscleKg, noKeyword.bodyFatKg, noKeyword.visceralFat],
    [31, 25, 11],
  );

  // 숫자가 없는 예약 메모나 투약 메모는 인바디로 읽지 않는다.
  assert.equal(parseInbody({ id: 4, date: '2026-12-01', title: '인바디 예약', content: '오전 9시 공복' }), null);
  assert.equal(parseInbody({ id: 5, date: '2026-12-02', title: '메모', content: '2.5mg/20클릭/왼' }), null);
});

test('인바디 체크포인트 분석: 1회차 기준, 감량 품질 판정, 3회차 직전·누적 비교', () => {
  const summary = summaryOf(60, (i) => 84 - i * 0.1);
  // 1회차: 체중을 생략해도 같은 날 daily 체중으로 보충하고 체지방량을 계산한다.
  const firstNote = { id: 1, date: iso(0), title: '인바디', content: '골격근 30.2kg / 체지방률 35.9% / 내장지방 14' };
  const one = plain(analyzeInbody(splitNotes([firstNote]).inbody, summary));
  assert.equal(one.count, 1);
  assert.equal(one.latest.weightKg, 84);
  assert.equal(one.latest.bodyFatKg, 30.2);
  assert.equal(one.sinceFirst, null);
  assert.equal(one.verdict.label, '1회차 기준');

  // 2회차: 체중 -3.0kg, 체지방 -3.0kg, 골격근 +0.1kg → 근육 유지 · 지방 감량
  const secondNote = { id: 2, date: iso(28), title: '인바디', content: '체중 81.0kg / 골격근 30.3kg / 체지방 27.2kg / 내장지방 12' };
  const two = plain(analyzeInbody(splitNotes([firstNote, secondNote]).inbody, summary));
  assert.equal(two.count, 2);
  assert.equal(two.sinceFirst.days, 28);
  assert.equal(two.sinceFirst.weightDeltaKg, -3);
  assert.equal(two.sinceFirst.fatDeltaKg, -3);
  assert.equal(two.sinceFirst.muscleDeltaKg, 0.1);
  assert.equal(Math.round(two.sinceFirst.fatSharePct), 100);
  assert.equal(two.sinceFirst.muscleSharePct, null);
  assert.equal(two.verdict.label, '근육 유지 · 지방 감량');
  assert.equal(two.verdict.tone, 'good');

  // 3회차: 근손실이 감량 체중의 25%를 넘으면 "근손실 주의"
  const thirdNote = { id: 3, date: iso(56), title: '인바디', content: '체중 79.0kg / 골격근 28.5kg / 체지방 26.8kg' };
  const three = plain(analyzeInbody(splitNotes([firstNote, secondNote, thirdNote]).inbody, summary));
  assert.equal(three.count, 3);
  assert.equal(three.sinceFirst.weightDeltaKg, -5);
  assert.equal(three.sinceFirst.muscleDeltaKg, -1.7);
  assert.ok(three.sinceFirst.muscleSharePct > 25);
  assert.equal(three.verdict.label, '근손실 주의');
  assert.equal(three.verdict.tone, 'warn');
  assert.equal(three.sincePrev.weightDeltaKg, -2);
  assert.equal(three.sincePrev.muscleDeltaKg, -1.8);

  // 같은 날짜에 두 번 적었으면 id가 큰 쪽을 쓴다.
  const dup = { id: 99, date: iso(0), title: '인바디', content: '체중 84.0kg / 골격근 30.5kg / 체지방률 35.5%' };
  const deduped = plain(analyzeInbody(splitNotes([firstNote, dup]).inbody, summary));
  assert.equal(deduped.count, 1);
  assert.equal(deduped.latest.skeletalMuscleKg, 30.5);
});

// 인바디 앱에서 옮겨 둔 기록(inbody.enc.json을 푼 내용). 값은 지어낸 것이다.
const INBODY_FILE = {
  v: 1,
  baseline: '2030-03-01',
  records: [
    { date: '2029-05-10', device: '770', weightKg: 80, skeletalMuscleKg: 30, bodyFatKg: 26, bodyFatPct: 32.5, visceralFat: 11, bmrKcal: 1520 },
    { date: '2029-08-10', device: 'H20N', weightKg: 81, skeletalMuscleKg: 31, bodyFatKg: null, bodyFatPct: 30, visceralFat: null, bmrKcal: null },
    { date: '2030-03-02', device: '270S', weightKg: 86, skeletalMuscleKg: 31, bodyFatKg: 30.5, bodyFatPct: 35.5, visceralFat: 14, bmrKcal: 1560 },
    { date: '2030-04-02', device: '270S', weightKg: 84, skeletalMuscleKg: 31.1, bodyFatKg: 28.6, bodyFatPct: 34, visceralFat: 12, bmrKcal: 1565 },
    { date: 'bad', device: '770', weightKg: 80, skeletalMuscleKg: 30, bodyFatKg: 26, bodyFatPct: 32.5 },
    { date: '2030-04-03', device: '770', weightKg: 84 },
  ],
};

test('옮겨 둔 인바디 파일: 형식이 틀린 기록은 버리고 빠진 체지방량은 계산한다', () => {
  const file = plain(parseInbodyFile(INBODY_FILE));
  assert.equal(file.baseline, '2030-03-01');
  assert.deepEqual(file.records.map((r) => r.date), ['2029-05-10', '2029-08-10', '2030-03-02', '2030-04-02']);
  assert.equal(file.records[1].bodyFatKg, 24.3);
  assert.equal(file.records[1].device, 'H20N');
  assert.equal(parseInbodyFile({ v: 2, records: [] }), null);
  assert.equal(parseInbodyFile(null), null);
  assert.equal(plain(parseInbodyFile({ v: 1, baseline: '3/1', records: [] })).baseline, null);
});

test('메모와 옮겨 둔 기록을 합치면 같은 날은 파일 값을 쓰고, 기준일 전 측정은 따로 둔다', () => {
  const file = parseInbodyFile(INBODY_FILE);
  const notes = [
    { id: 1, date: '2030-04-02', title: '인바디', content: '체중 99.0kg / 골격근 20.0kg / 체지방 40.0kg' },
    { id: 2, date: '2030-05-02', title: '인바디', content: '체중 83.0kg / 골격근 31.2kg / 체지방 27.4kg / 체지방률 33.0%' },
  ];
  assert.equal(mergeInbody(splitNotes(notes).inbody, file.records).length, 5);
  const data = plain(inbodyOf(notes, null, file));
  assert.deepEqual(data.earlier.map((r) => r.date), ['2029-05-10', '2029-08-10']);
  assert.deepEqual(data.items.map((r) => r.date), ['2030-03-02', '2030-04-02', '2030-05-02']);
  assert.equal(data.count, 3);
  assert.equal(data.items[1].skeletalMuscleKg, 31.1);  // 같은 날 메모(20.0)가 아니라 파일 값
  assert.equal(data.first.date, '2030-03-02');
  assert.equal(data.sinceFirst.weightDeltaKg, -3);
  assert.equal(data.sinceFirst.fatDeltaKg, -3.1);
  assert.equal(data.sinceFirst.muscleDeltaKg, 0.2);
  assert.equal(data.verdict.label, '근육 유지 · 지방 감량');
  // 표의 괄호 값은 같은 묶음 안에서만 센다: 기준 측정의 첫 행은 이전 측정과 비교하지 않는다.
  assert.equal(data.items[0].deltaPrev, null);
  assert.equal(data.earlier[1].deltaPrev.muscleDeltaKg, 1);

  // 파일이 없으면 지금처럼 메모만, 기준일이 없으면 가장 오래된 측정이 기준이다.
  assert.equal(plain(inbodyOf(notes, null, null)).count, 2);
  const noBaseline = plain(inbodyOf([], null, { baseline: null, records: file.records }));
  assert.equal(noBaseline.count, 4);
  assert.deepEqual(noBaseline.earlier, []);
  // 기준일 뒤에 측정이 없으면 기준일을 무시하고 모두 보여 준다.
  const late = plain(inbodyOf([], null, { baseline: '2031-01-01', records: file.records }));
  assert.equal(late.count, 4);
  assert.equal(inbodyOf([], null, null), null);
});

test('analyze도 옮겨 둔 인바디 기록을 합친다', () => {
  const a = plain(analyze(summaryOf(60, (i) => 84 - i * 0.05), [SETTINGS], '2030-06-01', parseInbodyFile(INBODY_FILE)));
  assert.equal(a.inbody.count, 2);
  assert.equal(a.inbody.earlier.length, 2);
});

// ---------- 화면 쪽: 이벤트, 잠금, 다시 받기 ----------
// 이 파일이 쓰는 만큼만 흉내 낸 DOM과 Vault로 init()부터 돌린다. 메모·요약은 지어낸 것이다.
class FakeNode {
  constructor(tag = 'div') {
    Object.assign(this, { tag, children: [], dataset: {}, listeners: {}, hidden: false, className: '', value: '', own: '', checked: false });
  }

  get textContent() { return this.own + this.children.map((c) => c.textContent).join(' '); }

  set textContent(text) { this.children = []; this.own = String(text); }

  append(...nodes) { this.children.push(...nodes); }

  replaceChildren(...nodes) { this.own = ''; this.children = nodes; }

  contains(node) { return this === node || this.children.some((c) => c.contains(node)); }

  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }

  fire(type, event = {}) { for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, ...event }); }
}

const PAGE_IDS = ['privateLog', 'privateLogVaultGate', 'privateLogForm', 'privateLogInput', 'privateLogRemember', 'privateLogView', 'privateLogAnalysis',
  'privateLogList', 'privateLogEmpty', 'privateLogLock', 'privateLogMessage', 'privateBrief', 'inbodyPanel', 'inbodyBody', 'inbodyEyebrow', 'inbodyVerdict', 'chartLib'];
const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((done) => setImmediate(done)); };
const DOSED = [...weekly(2.5, 14, 28), { id: 80, date: iso(20), title: '인바디', content: '체중 84.0kg / 골격근 30.2kg / 체지방률 35.9%' }];
const sealed = (notes) => ({ v: 2, alg: 'A256GCM', payload: { v: 1, notes } });

// answer(url)은 응답(값 또는 Promise)이나 null(끝나지 않는 요청)이다. 요약 요청에 답하는 app.js의 몫은 summary로 흉내 낸다.
function openPage({ today = iso(34), unlocked = true, answer, summary = null, saved = {} } = {}) {
  const nodes = Object.fromEntries(PAGE_IDS.map((id) => [id, new FakeNode()]));
  const app = new FakeNode();
  const win = new EventTarget();
  const sent = [];
  for (const type of ['summary-request', 'dose-ready']) win.addEventListener(`garmin-weight:${type}`, (e) => sent.push(e.detail?.reason || type));
  if (summary) {
    win.addEventListener('garmin-weight:summary-request', () => win.dispatchEvent(new CustomEvent('garmin-weight:summary-ready', { detail: { summary } })));
  }
  const requests = [];
  const timers = [];
  const page = { nodes, app, win, sent, requests, timers, mounts: 0, unlocked, lockError: 'locked' };
  const fetch = (url, { signal } = {}) => {
    const request = { url: url.split('?')[0], signal };
    requests.push(request);
    const body = answer(request.url, requests);
    const response = (value) => (value === undefined ? { ok: false, status: 404 } : { ok: true, status: 200, json: async () => value });
    return new Promise((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      if (body !== null) Promise.resolve(body).then((value) => resolve(response(value)));
    });
  };
  const store = (items) => ({ getItem: (k) => items[k] ?? null, setItem: (k, v) => { items[k] = v; }, removeItem: (k) => { delete items[k]; } });
  const FixedDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [`${today}T12:00:00+09:00`])); }
  };
  win.Vault = {
    ready: async () => {},
    isUnlocked: () => page.unlocked,
    message: (error) => `안내:${error.code}`,
    lock: () => { page.unlocked = false; win.dispatchEvent(new CustomEvent('vault:change', { detail: { type: 'lock', local: true } })); },
    decryptEnvelope: async (raw) => {
      if (!page.unlocked) throw Object.assign(new Error('vault'), { name: 'VaultError', code: page.lockError });
      return raw.payload;
    },
    mountEntry: (container, { message }) => {
      page.mounts += 1;
      const form = new FakeNode('form');
      form.textContent = message;
      container.replaceChildren(form);
      return { form, setMessage: (text) => { form.textContent = text; } };
    },
  };
  const sandbox = vm.createContext({
    window: win, crypto: webcrypto, atob, TextEncoder, TextDecoder, Uint8Array, Date: FixedDate, CustomEvent, AbortController, fetch,
    localStorage: store(saved), sessionStorage: store({}), setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
    document: { readyState: 'interactive', documentElement: {}, getElementById: (id) => nodes[id] || null, querySelector: () => app, createElement: (tag) => new FakeNode(tag) },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  });
  for (const file of ['app.helpers.js', 'dose-trend.js', 'private-log.js']) {
    vm.runInContext(readFileSync(new URL(`../garmin-weight/${file}`, import.meta.url), 'utf8'), sandbox);
  }
  page.emit = (type, detail) => win.dispatchEvent(new CustomEvent(type, { detail }));
  page.run = (ms) => { for (const timer of timers) if (timer.ms === ms && timer.fn) { const { fn } = timer; timer.fn = null; fn(); } };
  page.notes = () => requests.filter((r) => r.url.includes('private.enc.json')).length;
  page.left = () => ['privateBrief', 'privateLogAnalysis', 'privateLogList', 'inbodyEyebrow', 'inbodyBody', 'inbodyVerdict'].filter((id) => nodes[id].textContent !== '');
  return page;
}
const summary35 = summaryOf(35, plateauTrend);
const serve = (notes) => (url) => (url.includes('private') ? sealed(notes) : undefined);

test('요약보다 늦게 와도 요약을 되받아 그리고, 메모는 한 번만 받는다', async () => {
  const page = openPage({ answer: serve(DOSED), summary: summary35 });
  await settle();
  assert.equal(page.sent.filter((s) => s === 'summary-request').length, 1);
  assert.equal(page.sent.at(-1), 'ready');
  assert.equal(page.nodes.privateBrief.hidden, false);
  assert.equal(page.notes(), 1);
  // 저장본 다음에 새 요약이 와도 방금 받은 메모를 다시 받지 않는다.
  page.emit('garmin-weight:summary-ready', { summary: summary35 });
  await settle();
  assert.equal(page.notes(), 1);
});

test('만료로 잠기면 vault:change가 없어도 지우고, 코드를 다시 넣으면 열린다', async () => {
  const page = openPage({ answer: serve(DOSED), summary: summary35 });
  await settle();
  assert.deepEqual(page.left(), ['privateBrief', 'privateLogAnalysis', 'privateLogList', 'inbodyEyebrow', 'inbodyBody', 'inbodyVerdict']);
  page.unlocked = false;
  page.emit('garmin-weight:locked');
  assert.deepEqual(page.left(), []);
  assert.equal(page.sent.at(-1), 'locked');
  assert.equal(page.mounts, 1);
  page.unlocked = true;
  page.emit('vault:change', { type: 'change', local: true });
  await settle();
  assert.equal(page.notes(), 2);
  assert.equal(page.nodes.privateBrief.hidden, false);
  assert.equal(page.nodes.privateLogVaultGate.hidden, true);
  assert.match(page.nodes.inbodyEyebrow.textContent, /1회 측정/);
});

test('직접 잠그면 두 이벤트가 모두 와도 코드 입력 칸은 한 번만 만든다', async () => {
  const page = openPage({ answer: serve(DOSED), summary: summary35 });
  await settle();
  // app.js는 vault:change를 듣고 garmin-weight:locked를 보낸다.
  page.win.addEventListener('vault:change', () => page.emit('garmin-weight:locked'));
  page.nodes.privateLogLock.fire('click');
  assert.deepEqual(page.left(), []);
  assert.equal(page.mounts, 1);
});

test('메모를 열다가 열쇠가 바뀐 것이 드러나면 뒤따르는 잠금이 안내를 지우지 않는다', async () => {
  const page = openPage({
    summary: summary35,
    answer: () => {  // 메모를 받는 사이에 열쇠가 바뀐다.
      page.unlocked = false;
      page.lockError = 'stale';
      return sealed(DOSED);
    },
  });
  await settle();
  assert.equal(page.nodes.privateLogVaultGate.textContent, '안내:stale');
  page.emit('garmin-weight:locked');
  page.emit('vault:change', { type: 'lock' });
  assert.equal(page.nodes.privateLogVaultGate.textContent, '안내:stale');
  assert.equal(page.mounts, 1);
});

test('옛 비밀번호 형식의 기록은 화면이 잠겨도 그대로 열려 있고, 여는 중이어도 끝까지 연다', async () => {
  const saved = { 'gw-private-log-key': FIXTURE.passphrase };
  const page = openPage({ unlocked: false, answer: (url) => (url.includes('private') ? FIXTURE.envelope : undefined), saved });
  await new Promise((done) => setImmediate(done));
  page.emit('garmin-weight:locked');  // 잠긴 채 열린 화면이 보낸다
  for (let i = 0; i < 500 && !page.nodes.privateLogList.children.length; i += 1) await new Promise((done) => setTimeout(done, 10));
  assert.equal(page.nodes.privateLogList.children.length, FIXTURE.payload.notes.length);
  page.emit('garmin-weight:locked');
  assert.equal(page.nodes.privateLogList.children.length, FIXTURE.payload.notes.length);
  assert.equal(saved['gw-private-log-key'], FIXTURE.passphrase);
});

test('Chart.js가 뒤늦게 살아나면 chart-ready에서 표시를 한 번만 등록하고, 그리기는 app.js에 맡긴다', async () => {
  const page = openPage({ answer: serve(DOSED), summary: summary35 });
  await settle();
  const calls = { register: 0, update: 0 };
  const marks = [];
  page.win.addEventListener('garmin-weight:marks-changed', (event) => marks.push(event.detail.now));
  page.win.Chart = { register: () => { calls.register += 1; }, getChart: () => ({ update: () => { calls.update += 1; } }) };
  page.emit('garmin-weight:chart-ready');
  assert.equal(calls.register, 1, '차트를 만들기 전에 등록이 끝난다');
  page.emit('garmin-weight:chart-ready');
  assert.equal(calls.register, 1);
  page.emit('garmin-weight:summary-ready', { summary: summary35 });
  assert.deepEqual(marks, [false]);
  page.nodes.privateLogLock.fire('click');
  assert.equal(marks.at(-1), true, '잠그면 바로 지운다');
  page.run(0);
  assert.equal(calls.update, 0);
});

test('메모 요청이 멈추면 10초에 그만두고, 새로고침은 앞 요청을 버리고 새로 받는다', async () => {
  let stuck = true;
  const page = openPage({ answer: (url) => (url.includes('private') ? (stuck ? null : sealed(DOSED)) : undefined), summary: summary35 });
  await settle();
  assert.equal(page.notes(), 1);
  // 저장본 다음의 요약처럼 사용자가 누르지 않은 것은 앞 요청을 기다린다.
  page.emit('garmin-weight:summary-ready', { summary: summary35 });
  assert.equal(page.notes(), 1);
  stuck = false;
  page.app.dataset.busy = 'true';
  page.emit('garmin-weight:summary-ready', { summary: summary35 });
  await settle();
  assert.equal(page.requests[0].signal.aborted, true);
  assert.equal(page.notes(), 2);
  assert.equal(page.sent.at(-1), 'ready');

  const slow = openPage({ answer: () => null, summary: summary35 });
  await settle();
  slow.run(10000);
  await settle();
  assert.equal(slow.requests[0].signal.aborted, true);
  assert.equal(slow.sent.at(-1), 'failed');
});

test('비밀번호로 여는 중에는 새로고침이 앞 요청을 버리지 않는다', async () => {
  const page = openPage({ unlocked: false, answer: () => null, summary: summary35, saved: { 'gw-private-log-key': 'x' } });
  await settle();
  assert.equal(page.notes(), 1);
  page.unlocked = true;
  page.app.dataset.busy = 'true';
  page.emit('garmin-weight:summary-ready', { summary: summary35 });
  page.emit('garmin-weight:summary-ready', { summary: summary35 });
  assert.equal(page.notes(), 1);
  assert.equal(page.requests[0].signal.aborted, false);
});

test('요약과 메모가 함께 실패한 뒤의 새로고침은 첫 요약이어도 메모를 다시 받는다', async () => {
  let online = false;
  const page = openPage({ answer: (url) => (url.includes('private') && online ? sealed(DOSED) : undefined) });
  await settle();
  assert.equal(page.sent.at(-1), 'failed');
  online = true;
  page.app.dataset.busy = 'true';
  page.emit('garmin-weight:summary-ready', { summary: summary35 });
  await settle();
  assert.equal(page.notes(), 2);
  assert.equal(page.sent.at(-1), 'ready');
});

test('4주가 차는 날: 요약이 그날까지 오지 않았으면 날짜 대신 다음 동기화 때 반영이라고 쓴다', async () => {
  const brief = async (days, today) => {
    const page = openPage({ answer: serve(weekly(2.5, 14, 35)), summary: summaryOf(days, plateauTrend), today });
    await settle();
    return page.nodes.privateBrief.textContent;
  };
  // 투약 시작은 14일째, 4주가 차는 날은 42일째(2월 12일)다.
  assert.equal(iso(42), '2030-02-12');
  assert.match(await brief(41, iso(41)), /현재 용량 4주 이상\(2월 12일부터\)/);
  const onTheDay = await brief(42, iso(42));  // 요약은 41일째까지
  assert.match(onTheDay, /4개 중 2개 충족/);
  assert.match(onTheDay, /현재 용량 4주 이상\(다음 동기화 때 반영\)/);
  assert.match(await brief(42, iso(44)), /현재 용량 4주 이상\(다음 동기화 때 반영\)/);
  // 요약이 그날까지 오면 판정이 충족으로 바뀌고 문구가 사라진다.
  const synced = await brief(43, iso(42));
  assert.match(synced, /4개 중 3개 충족/);
  assert.doesNotMatch(synced, /4주 이상/);
  const a = plain(analyze(summaryOf(42, plateauTrend), weekly(2.5, 14, 35), iso(42)));
  assert.equal(a.asOf, iso(42));
  assert.equal(a.checks.find((c) => c.key === 'weeks').ok, false);
});
