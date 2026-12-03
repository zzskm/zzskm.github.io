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
vm.runInContext(SOURCE, context);
const { decryptEnvelope, doseOf, noteClicksOf, fmtNoteDate, fmtDose, parseSettings, splitNotes, clicksFor, penFor, analyze, RULES } = context.window.GWPrivateLog;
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
