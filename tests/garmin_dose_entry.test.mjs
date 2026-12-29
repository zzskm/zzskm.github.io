// me/dose/dose-entry.js 단위 테스트 및 garmin-weight 파서 왕복 호환 검증.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';

const ENTRY_SRC = readFileSync(new URL('../me/dose/dose-entry.js', import.meta.url), 'utf8');
const HELPERS_SRC = readFileSync(new URL('../garmin-weight/app.helpers.js', import.meta.url), 'utf8');
const TREND_SRC = readFileSync(new URL('../garmin-weight/dose-trend.js', import.meta.url), 'utf8');
const PRIVATE_SRC = readFileSync(new URL('../garmin-weight/private-log.js', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../me/dose/index.html', import.meta.url), 'utf8');

const context = vm.createContext({
  window: {},
  globalThis: {},
  crypto: webcrypto,
  atob,
  btoa,
  TextEncoder,
  TextDecoder,
  Uint8Array,
  Date,
  Number,
  String,
  JSON,
  Error,
  Math,
  Map,
  Set,
  Array,
  Object,
});
context.globalThis = context;
vm.runInContext(HELPERS_SRC, context);
vm.runInContext(TREND_SRC, context);
vm.runInContext(PRIVATE_SRC, context);
vm.runInContext(ENTRY_SRC, context);

const Entry = context.window.DoseEntry;
const Trend = context.window.GWDoseTrend;
const PrivateLog = context.window.GWPrivateLog;

test('투약 메모 포맷이 dose-trend.js / private-log.js 파서와 왕복 호환된다', () => {
  const content = Entry.formatDoseContent({
    mg: 2.5,
    penTotalMg: 30,
    site: '왼',
    newPen: true,
    memo: '컨디션 무난',
  });
  assert.equal(content, '2.5mg/20클릭/왼/새 펜\n컨디션 무난');
  assert.equal(Trend.doseOf({ title: '기록', content }), 2.5);
  assert.equal(Trend.noteClicksOf({ title: '기록', content }), 20);
  assert.equal(Entry.siteOfNote({ title: '기록', content }, Trend), '왼');
  assert.match(content, /새 펜/);

  const over = Entry.calcClicks(10, 30);
  assert.equal(over.overPen, true);
  assert.equal(Entry.formatDoseContent({ mg: 10, penTotalMg: 30, site: '오른' }), '10mg/오른');
});

test('인바디 포맷과 자동 계산이 private-log.js parseInbody와 왕복 호환된다', () => {
  const derived = Entry.deriveInbody({ weightKg: 84, bodyFatPct: 35 });
  assert.equal(derived.derivedField, 'bodyFatKg');
  assert.equal(derived.bodyFatKg, 29.4);

  const content = Entry.formatInbodyContent({
    weightKg: 84,
    skeletalMuscleKg: 30.2,
    bodyFatPct: 35,
    visceralFat: 14,
    bmrKcal: 1650,
  });
  const parsed = PrivateLog.parseInbody({ id: 1, date: '2026-12-24', title: '인바디', content });
  assert.ok(parsed);
  assert.equal(parsed.weightKg, 84);
  assert.equal(parsed.skeletalMuscleKg, 30.2);
  assert.equal(parsed.bodyFatKg, 29.4);
  assert.equal(parsed.bodyFatPct, 35);
  assert.equal(parsed.visceralFat, 14);
  assert.equal(parsed.bmrKcal, 1650);
});

test('설정 메모 포맷이 private-log.js parseSettings와 왕복 호환된다', () => {
  const perDose = Entry.formatSettingsContent({ stepsText: '2.5, 5, 3.5, 2.5', penTotalMg: 30, penFormat: 'perDose' });
  assert.equal(perDose, '단계: 2.5, 3.5, 5\n펜: 1회분 = 7.5mg = 60클릭');
  const parsed1 = PrivateLog.parseSettings({ date: '2026-12-24', title: '설정', content: perDose });
  assert.deepEqual([...parsed1.steps], [2.5, 3.5, 5]);
  assert.equal(parsed1.penTotalMg, 30);

  const total = Entry.formatSettingsContent({ stepsText: '2.5, 5', penTotalMg: 20, penFormat: 'total' });
  assert.equal(total, '단계: 2.5, 5\n펜: 20mg');
  const parsed2 = PrivateLog.parseSettings({ date: '2026-12-24', title: '설정', content: total });
  assert.equal(parsed2.penTotalMg, 20);
});

test('투여 부위 추출과 순환 추천(좌우 / 부위별)', () => {
  assert.equal(Entry.analyzeSiteRotation([], Trend).recommended, '복부 왼');

  // 좌우만 적은 메모는 복부로 센다.
  const dosesSimple = [
    { date: '2026-12-03', note: { title: '기록', content: '2.5mg/20클릭/왼' } },
    { date: '2026-12-10', note: { title: '기록', content: '2.5mg/20클릭/오른' } },
    { date: '2026-12-17', note: { title: '기록', content: '2.5mg/20클릭/왼' } },
  ];
  const rot1 = Entry.analyzeSiteRotation(dosesSimple, Trend);
  assert.equal(rot1.last.site, '복부 왼');
  assert.equal(rot1.recommended, '복부 오른');
  assert.equal(rot1.counts['복부 왼'], 2);
  assert.equal(rot1.counts['복부 오른'], 1);

  const dosesArea = [
    { date: '2026-12-03', note: { title: '기록', content: '2.5mg/20클릭/복부 왼' } },
    { date: '2026-12-10', note: { title: '기록', content: '2.5mg/20클릭/복부 오른' } },
    { date: '2026-12-17', note: { title: '기록', content: '2.5mg/20클릭/허벅지 왼' } },
    { date: '2026-12-24', note: { title: '기록', content: '2.5mg/20클릭/복부 왼' } },
  ];
  const rot2 = Entry.analyzeSiteRotation(dosesArea, Trend);
  assert.equal(rot2.last.site, '복부 왼');
  assert.equal(rot2.recommended, '복부 오른');
});

test('부위는 용량을 적은 줄의 / 칸에서만 읽는다', () => {
  const siteOf = (content, title = '기록') => Entry.siteOfNote({ title, content }, Trend);
  assert.equal(siteOf('7.5mg/60클릭/복부 오른\n왼팔이 뻐근함'), '복부 오른');
  assert.equal(siteOf('7.5mg/60클릭\n배가 조금 아픔'), null);
  assert.equal(siteOf('7.5mg/60클릭/왼/새 펜\n오른쪽 어깨 운동'), '왼');
  assert.equal(siteOf('단계: 2.5, 5\n7.5mg/60클릭/허벅지 왼'), '허벅지 왼');
  assert.equal(siteOf('', '7.5mg/60클릭/복부 왼'), '복부 왼');
  assert.equal(siteOf('배가 조금 아픔'), null);
});

test('보낸 메모는 자료에 나올 때까지만 기록에 얹고, 겹치지 않는다', () => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const old = { id: 1, date: '2030-05-07', title: '기록', content: '7.5mg/60클릭/복부 왼' };
  const draft = { date: '2030-05-14', title: '기록', content: '7.5mg/60클릭/복부 오른\n메모', noteId: null };
  const [, added] = Entry.mergeSentNotes([old], [{ draft }]);
  assert.equal(added.pending, true);
  assert.ok(added.id > 10 ** 12);
  // Garmin이 줄바꿈을 바꿔 돌려줘도 같은 메모다.
  const real = { id: 2, date: '2030-05-14', title: '기록 ', content: '7.5mg/60클릭/복부 오른\r\n메모' };
  assert.deepEqual(plain(Entry.mergeSentNotes([old, real], [{ draft }])), [old, real]);
  // 저장한 뒤에 모은 자료에 없으면 Garmin에서 지웠거나 고친 것이다.
  assert.equal(Entry.mergeSentNotes([old], [{ draft, savedAt: 1000 }], 1000).length, 1);
  assert.equal(Entry.mergeSentNotes([old], [{ draft, savedAt: 1000 }], 999).length, 2);
  const edit = { date: '2030-05-08', title: '기록', content: '7.5mg/60클릭/왼', noteId: 1 };
  assert.deepEqual(plain(Entry.mergeSentNotes([old], [{ draft: edit }])), [{ id: 1, date: edit.date, title: '기록', content: edit.content }]);
});

test('실행 응답과 작업 목록에서 메모의 결과를 읽는다', () => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const url = 'https://github.com/o/r/actions/runs/5';
  assert.deepEqual(plain(Entry.runOf({ workflow_run_id: 5, html_url: url })), { id: 5, url });
  assert.equal(Entry.runOf({ workflow_run_id: 5, html_url: 'https://example.com/' }).url, null);
  for (const body of [null, {}, { workflow_run_id: '5' }, { workflow_run_id: 0 }]) assert.equal(Entry.runOf(body), null);

  const jobs = (note, report, conclusion) => [{
    status: conclusion ? 'completed' : 'in_progress', conclusion,
    steps: [{ name: 'Add calendar note', conclusion: note, completed_at: '2030-05-14T03:00:00Z' }, { name: 'Report a failed note', conclusion: report }],
  }];
  const stateOf = (...args) => Entry.noteRunResult(jobs(...args)).state;
  assert.equal(Entry.noteRunResult([]).state, 'pending');
  assert.equal(stateOf(null, null, null), 'pending');
  assert.equal(stateOf('success', null, null), 'pending');
  assert.equal(stateOf('success', 'failure', null), 'failed');
  assert.equal(stateOf('failure', 'skipped', 'success'), 'failed');
  assert.equal(stateOf('success', 'skipped', 'timed_out'), 'unknown');
  assert.deepEqual(plain(Entry.noteRunResult(jobs('success', 'skipped', 'failure'))),
    { state: 'saved', savedAt: Date.parse('2030-05-14T03:00:00Z'), collectFailed: true });
  // 단계 이름이 바뀌면 저장됐다고 하지 않는다.
  assert.equal(Entry.noteRunResult([{ status: 'completed', conclusion: 'success', steps: [] }]).state, 'unknown');
});

test('단계표에 없는 용량과 오늘에서 먼 날짜만 되묻는다', () => {
  const ask = (date, content, more = {}) => Entry.draftQuestion({
    draft: { date, title: '기록', content }, today: '2030-05-14', steps: [5, 7.5, 10], doseTrendApi: Trend, ...more,
  });
  assert.equal(ask('2030-05-14', '7.5mg/60클릭/복부 왼'), null);
  assert.match(ask('2030-05-14', '75mg/복부 왼'), /75mg은 단계표에 없는/);
  assert.match(ask('2031-05-14', '7.5mg'), /365일 뒤/);
  assert.match(ask('2030-04-01', '7.5mg'), /43일 앞/);
  assert.equal(ask('2030-05-21', '7.5mg'), null);
  assert.equal(ask('2030-05-14', '체중 84.0kg / 체지방률 30.0%'), null);
  // 단계표를 모르면 가장 큰 펜의 1회분을 넘을 때만 묻는다.
  assert.equal(ask('2030-05-14', '6mg', { steps: null }), null);
  assert.match(ask('2030-05-14', '75mg', { steps: null }), /가장 큰 펜/);
  // 고치지 않은 값은 묻지 않는다.
  const original = { id: 3, date: '2030-01-02', title: '기록', content: '6mg' };
  assert.equal(ask('2030-01-02', '6mg/왼', { original }), null);
});

test('기존 일정 대비 비교와 같은 날 중복 감지', () => {
  const doses = [
    { date: '2026-12-03', mg: 2.5, note: { id: 1, date: '2026-12-03', content: '2.5mg' } },
    { date: '2026-12-10', mg: 2.5, note: { id: 2, date: '2026-12-10', content: '2.5mg' } },
    { date: '2026-12-17', mg: 2.5, note: { id: 3, date: '2026-12-17', content: '2.5mg' } },
  ];
  const onTime = Entry.compareWithSchedule({ targetDate: '2026-12-24', doses });
  assert.equal(onTime.daysSincePrev, 7);
  assert.equal(onTime.deltaFromPlanned, 0);
  assert.equal(onTime.plannedDate, '2026-12-24');
  assert.equal(onTime.duplicate, null);
  assert.equal(onTime.avgInterval, 7);

  const dup = Entry.compareWithSchedule({ targetDate: '2026-12-17', doses });
  assert.equal(dup.duplicate.note.id, 3);
  const editing = Entry.compareWithSchedule({ targetDate: '2026-12-17', doses, editingNoteId: 3 });
  assert.equal(editing.duplicate, null);
});

test('투약 후 펜 잔여 클릭 시뮬레이션과 부족 경고', () => {
  const simOk = Entry.simulatePenAfterDose({
    penUsage: { remainingClicks: 100, pastInUse: false, daysOpen: 14, discardDate: '2027-01-09' },
    plannedClicks: 40,
    newPen: false,
  });
  assert.equal(simOk.insufficient, false);
  assert.equal(simOk.afterClicks, 60);
  assert.equal(simOk.dosesLeftAfter, 1);

  const simShort = Entry.simulatePenAfterDose({
    penUsage: { remainingClicks: 20, pastInUse: false, daysOpen: 21, discardDate: '2027-01-02' },
    plannedClicks: 40,
    newPen: false,
  });
  assert.equal(simShort.insufficient, true);
  assert.equal(simShort.afterClicks, -20);

  const simNew = Entry.simulatePenAfterDose({ penUsage: { remainingClicks: 20 }, plannedClicks: 40, newPen: true });
  assert.equal(simNew.mode, 'new');
  assert.equal(simNew.afterClicks, 200);
  assert.equal(simNew.dosesLeftAfter, 5);
});

test('하이브리드 암호화 봉투는 패딩되고 원문을 드러내지 않으며 개인키로 복호화된다', async () => {
  const pair = await webcrypto.subtle.generateKey(
    { name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['encrypt', 'decrypt'],
  );
  const spki = Buffer.from(await webcrypto.subtle.exportKey('spki', pair.publicKey)).toString('base64');
  const pubDoc = { v: 1, alg: Entry.ALG, kid: 'testkid1', spki };
  const payload = { v: 1, date: '2026-12-24', title: '비공개제목', content: '2.5mg/20클릭/왼' };

  const env = await Entry.encryptNoteEnvelope(pubDoc, payload, webcrypto);
  const serialized = JSON.stringify(env);
  assert.equal(env.v, 1);
  assert.equal(env.alg, Entry.ALG);
  assert.equal(env.kid, 'testkid1');
  assert.equal(serialized.includes('비공개제목'), false);
  assert.equal(serialized.includes('2026-12-24'), false);
  assert.equal(serialized.includes('2.5mg'), false);

  const rawCt = Buffer.from(env.ct, 'base64');
  assert.equal((rawCt.length - 16) % Entry.PAD_BLOCK, 0);

  const aesRaw = await webcrypto.subtle.decrypt({ name: 'RSA-OAEP' }, pair.privateKey, Buffer.from(env.ek, 'base64'));
  const aesKey = await webcrypto.subtle.importKey('raw', aesRaw, { name: 'AES-GCM' }, false, ['decrypt']);
  const plainBuf = await webcrypto.subtle.decrypt(
    { name: 'AES-GCM', iv: Buffer.from(env.iv, 'base64'), additionalData: new TextEncoder().encode(Entry.AAD_TEXT) },
    aesKey,
    rawCt,
  );
  assert.deepEqual(JSON.parse(new TextDecoder().decode(plainBuf)), payload);
});

test('me/dose/index.html은 noindex와 필수 스크립트를 갖추고 약품명을 노출하지 않는다', () => {
  assert.match(HTML, /<meta name="robots" content="noindex"/);
  assert.ok(HTML.includes('../../vault/vault-core.js?v='));
  assert.ok(HTML.includes('../../vault/vault.js?v='));
  assert.ok(HTML.includes('../../garmin-weight/app.helpers.js'));
  assert.ok(HTML.includes('../../garmin-weight/dose-trend.js'));
  assert.ok(HTML.includes('../../garmin-weight/private-log.js'));
  assert.equal(/마운자로|mounjaro|위고비|wegovy/i.test(HTML), false);
});
