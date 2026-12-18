'use strict';

// 비공개 기록: Garmin 캘린더 메모를 암호화한 data/private.enc.json을 비밀번호로 브라우저 안에서 푼다.
// 형식과 이유는 scripts/private_log.py의 머리말에 있다. 비밀번호와 푼 내용은 서버로 보내지 않는다.
// 비밀번호는 "이 브라우저에 기억"을 고른 때만 localStorage에, 아니면 이 탭(sessionStorage)에만 둔다.
(() => {
  const DATA_URL = '../feeds/garmin-weight/data/private.enc.json';
  const DATA_SITE_NAME = 'garmin-weight/data/private.enc.json';
  // 인바디 앱에서 옮겨 둔 기록. 수집과 상관없는 정적 파일이라 이 폴더에 있다. 메모를 vault로 연 뒤에 받는다.
  const INBODY_URL = './inbody.enc.json';
  const INBODY_SITE_NAME = 'garmin-weight/inbody.enc.json';
  const STORE_KEY = 'gw-private-log-key';
  const CHART_ID = 'weightChart';
  const FETCH_TIMEOUT_MS = 10000;
  const KDF_NAME = 'PBKDF2-SHA256';
  const MIN_ITERATIONS = 100000;
  const isVaultEnvelope = (value) => Boolean(value && typeof value === 'object' && value.v === 2 && value.alg === 'A256GCM');
  let unlockedViaVault = false;
  let vaultMode = false;

  const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

  // 파이썬 쪽(private_log.decrypt)과 같은 검사를 한다. 틀린 비밀번호는 AES-GCM 태그 검사에서 걸린다.
  async function decryptEnvelope(envelope, passphrase, subtle = globalThis.crypto?.subtle) {
    if (!subtle) throw new Error('unsupported');
    if (!envelope || envelope.v !== 1 || envelope.kdf !== KDF_NAME) throw new Error('format');
    const iterations = envelope.iterations;
    if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS) throw new Error('format');
    const base = await subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    const key = await subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(envelope.salt), iterations },
      base, { name: 'AES-GCM', length: 256 }, false, ['decrypt'],
    );
    let plain;
    try {
      plain = await subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(envelope.iv) }, key, fromBase64(envelope.data));
    } catch {
      throw new Error('key');
    }
    const payload = JSON.parse(new TextDecoder().decode(plain));
    if (!payload || !Array.isArray(payload.notes)) throw new Error('format');
    return payload;
  }

  // 메모에서 용량과 클릭 수를 읽는 방법은 개인 대시보드와 같이 쓰도록 dose-trend.js에 있다.
  const { doseText, doseOf, noteClicksOf, fmtDose, doseNotes } = window.GWDoseTrend;

  // 날짜를 YYYY-MM-DD 그대로 보여 주면 요일을 알 수 없다. 투약은 요일이 중요하다.
  function fmtNoteDate(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    const weekday = '일월화수목금토'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    return `${y}.${String(m).padStart(2, '0')}.${String(d).padStart(2, '0')} (${weekday})`;
  }

  // ---------- 용량 분석 (사용자 기준, 2026-12-03) ----------
  // 주간 감량이 체중의 1%를 넘으면 너무 빠르다. 3주 연속 주간 감량이 0.25% 미만이면 정체다.
  // 증량을 고려할 조건: 정체, 현재 용량 4주 이상(허가 용법의 최소 간격), 최근 3주 모두 1% 이하, 측정 충분.
  // 다음 용량은 계산하지 않는다. 설정 메모의 단계표(처방 의료진과 정한 것)에서 다음 칸을 읽는다.
  // 주간 감량률의 계산과 기준은 공개 화면의 주간 감량률 패널과 같다(app.helpers.js).
  const { WEEKLY_RULES, trendOn, weeklyLosses, weighInsPerWeek, dayNumber, dayIso, todayKst } = window.GWAppHelpers;
  const RULES = { ...WEEKLY_RULES, minWeeksOnDose: 4 };
  // 펜과 클릭: 사용자의 계산기와 같은 기준(다회용 펜). 2.4 mL 펜, 1회 0.6 mL = 60클릭, 4회분.
  const PEN_TOTALS_MG = [10, 20, 30, 40];
  const CLICKS_PER_DOSE = 60;
  const DOSES_PER_PEN = 4;
  // 펜 하나에 든 클릭 수(60클릭 × 4회분)와 첫 사용 뒤 쓸 수 있는 날 수(제조사 안내: 첫 사용 30일 뒤 폐기).
  const PEN_TOTAL_CLICKS = CLICKS_PER_DOSE * DOSES_PER_PEN;
  const PEN_IN_USE_DAYS = 30;
  const DOSE_INTERVAL_DAYS = 7;
  const dayOf = dayNumber;

  // 설정 메모: "단계: 2.5, 3.0, 3.5" 줄과 "펜: 20mg"(펜 총량) 줄. 둘 중 하나만 있어도 설정이다.
  function parseSettings(note) {
    const text = `${note?.title || ''}\n${note?.content || ''}`;
    const steps = text.match(/^\s*단계\s*[:：]\s*(.+)$/m);
    const pen = text.match(/^\s*펜\s*[:：]\s*(.+)$/m);
    if (!steps && !pen) return null;
    const settings = { date: note.date, steps: null, penTotalMg: null, clicksPerDose: CLICKS_PER_DOSE, penProblem: null };
    if (steps) {
      const values = (steps[1].match(/\d+(?:[.,]\d+)?/g) || []).map((v) => Number(v.replace(',', '.'))).filter((v) => v > 0);
      settings.steps = [...new Set(values)].sort((a, b) => a - b);
    }
    if (pen) {
      // "펜: 20mg"(펜 총량) 또는 "펜: 1회분 = 7.5mg = 60클릭"(1회 고정 용량). "1회"가 있으면 1회 용량으로 읽는다.
      const line = pen[1];
      const mg = Number((line.match(/(\d+(?:[.,]\d+)?)\s*mg/i) || [])[1]?.replace(',', '.'));
      const perDose = /1\s*회/.test(line);
      const total = perDose ? mg * DOSES_PER_PEN : mg;
      const clicks = Number((line.match(/(\d+)\s*클릭/) || [])[1]);
      if (PEN_TOTALS_MG.includes(total)) settings.penTotalMg = total;
      else settings.penProblem = '펜은 총량(10, 20, 30, 40mg)이나 "1회분 = 2.5/5/7.5/10mg"으로 적어 주세요.';
      if (clicks && clicks !== CLICKS_PER_DOSE) {
        settings.penProblem = `1회분은 ${CLICKS_PER_DOSE}클릭으로 계산합니다(계산기와 같은 기준). 메모에는 ${clicks}클릭으로 적혀 있습니다.`;
      }
    }
    return settings;
  }

  // 인바디(체성분) 메모 파싱. 제목이나 내용에 "인바디"/"InBody"와 체성분 수치 1개 이상이 있거나,
  // 체성분 수치(골격근·체지방량·체지방률)가 2개 이상 적혀 있으면 인바디 체크포인트로 읽는다.
  const INBODY_KEYWORD = /인바디|inbody/i;
  const round1 = (v) => Math.round(v * 10) / 10;
  function matchNum(text, regex, min, max) {
    const match = text.match(regex);
    if (!match) return null;
    const value = Number(match[1].replace(',', '.'));
    return Number.isFinite(value) && value >= min && value <= max ? value : null;
  }

  function deriveBodyComposition(rec) {
    let { weightKg, bodyFatKg, bodyFatPct } = rec;
    if (bodyFatKg === null && weightKg !== null && bodyFatPct !== null) {
      bodyFatKg = round1((weightKg * bodyFatPct) / 100);
    } else if (bodyFatPct === null && weightKg !== null && bodyFatKg !== null && weightKg > 0) {
      bodyFatPct = round1((bodyFatKg / weightKg) * 100);
    } else if (weightKg === null && bodyFatKg !== null && bodyFatPct !== null && bodyFatPct > 0) {
      weightKg = round1(bodyFatKg / (bodyFatPct / 100));
    }
    return { ...rec, weightKg, bodyFatKg, bodyFatPct };
  }

  function parseInbody(note) {
    if (!note || typeof note.date !== 'string') return null;
    const text = `${note.title || ''}\n${note.content || ''}`;
    const weightKg = matchNum(text, /(?:^|[\s,/|·;(])(?:체중|몸무게|weight)\s*[:：=]?\s*(\d+(?:[.,]\d+)?)\s*(?:kg)?(?=$|[\s,/|·;)])/i, 30, 250);
    const skeletalMuscleKg = matchNum(text, /(?:^|[\s,/|·;(])(?:골격근량|골격근|근육량|SMM)\s*[:：=]?\s*(\d+(?:[.,]\d+)?)\s*(?:kg)?(?=$|[\s,/|·;)])/i, 5, 120);
    const bodyFatPct = matchNum(text, /(?:^|[\s,/|·;(])(?:체지방률|체지방율|PBF)\s*[:：=]?\s*(\d+(?:[.,]\d+)?)\s*%?(?=$|[\s,/|·;)])/i, 3, 75)
      ?? matchNum(text, /(?:^|[\s,/|·;(])(?:체지방량|체지방|body\s*fat)\s*[:：=]?\s*(\d+(?:[.,]\d+)?)\s*%(?=$|[\s,/|·;)])/i, 3, 75);
    let bodyFatKg = matchNum(text, /(?:^|[\s,/|·;(])체지방량\s*[:：=]?\s*(\d+(?:[.,]\d+)?)\s*(?:kg)?(?=$|[\s,/|·;)])/i, 1, 150)
      ?? matchNum(text, /(?:^|[\s,/|·;(])(?:체지방|지방량|body\s*fat)\s*[:：=]?\s*(\d+(?:[.,]\d+)?)\s*kg(?=$|[\s,/|·;)])/i, 1, 150);
    if (bodyFatKg === null && bodyFatPct !== null) {
      bodyFatKg = matchNum(text, /(?:^|[\s,/|·;(])(?:체지방|지방량)\s*[:：=]?\s*(\d+(?:[.,]\d+)?)(?=$|[\s,/|·;)])/i, 1, 150);
    }
    const visceralFat = matchNum(text, /(?:^|[\s,/|·;(])(?:내장지방(?:\s*레벨)?|내장)\s*[:：=]?\s*(\d+(?:[.,]\d+)?)\s*(?:lv|레벨)?(?=$|[\s,/|·;)])/i, 1, 50);
    const bmrKcal = matchNum(text, /(?:^|[\s,/|·;(])(?:기초대사량|기초대사|BMR)\s*[:：=]?\s*(\d{3,4})\s*(?:kcal)?(?=$|[\s,/|·;)])/i, 500, 5000);
    const compFields = [skeletalMuscleKg, bodyFatKg, bodyFatPct].filter((v) => v !== null).length;
    if (!(INBODY_KEYWORD.test(text) && compFields >= 1) && compFields < 2) return null;
    return deriveBodyComposition({
      date: note.date,
      weightKg,
      skeletalMuscleKg,
      bodyFatKg,
      bodyFatPct,
      visceralFat,
      bmrKcal,
      note,
    });
  }

  // 메모를 설정(가장 최근 것), 투약(용량이 적힌 메모), 인바디 체크포인트로 나눈다.
  function splitNotes(notes) {
    let settings = null;
    const doses = [];
    const inbody = [];
    const ordered = [...notes].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.id || 0) - (b.id || 0)));
    for (const note of ordered) {
      const parsed = parseSettings(note);
      if (parsed) settings = parsed;
      const mg = doseOf(note);
      if (mg !== null) doses.push({ date: note.date, mg, clicks: noteClicksOf(note), note });
      const comp = parseInbody(note);
      if (comp) inbody.push(comp);
    }
    return { settings, doses, inbody };
  }

  // 인바디 앱에서 내보낸 기록을 한 번 옮겨 둔 파일(inbody.enc.json, vault로 잠김)의 내용.
  // { v: 1, baseline: 'YYYY-MM-DD', records: [{ date, device, weightKg, skeletalMuscleKg, bodyFatKg, bodyFatPct, visceralFat, bmrKcal }] }
  // baseline은 누적 변화를 세기 시작하는 날이다. 공개 파일에 두지 않으려고 잠긴 파일 안에 둔다.
  const INBODY_FIELDS = ['weightKg', 'skeletalMuscleKg', 'bodyFatKg', 'bodyFatPct', 'visceralFat', 'bmrKcal'];
  const isIsoDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  function parseInbodyFile(payload) {
    if (!payload || payload.v !== 1 || !Array.isArray(payload.records)) return null;
    const records = [];
    for (const raw of payload.records) {
      if (!raw || !isIsoDate(raw.date)) continue;
      const rec = { date: raw.date, device: typeof raw.device === 'string' && raw.device ? raw.device : null, note: null };
      for (const field of INBODY_FIELDS) rec[field] = Number.isFinite(raw[field]) ? raw[field] : null;
      if (rec.skeletalMuscleKg === null && rec.bodyFatKg === null && rec.bodyFatPct === null) continue;
      records.push(deriveBodyComposition(rec));
    }
    return { baseline: isIsoDate(payload.baseline) ? payload.baseline : null, records };
  }

  // 메모 기록과 옮겨 둔 기록을 합친다. 같은 날 둘 다 있으면 장비가 잰 값(파일)을 쓴다.
  function mergeInbody(noteRecords = [], fileRecords = []) {
    const byDate = new Map();
    for (const rec of noteRecords) byDate.set(rec.date, rec);
    for (const rec of fileRecords) byDate.set(rec.date, rec);
    return [...byDate.values()];
  }

  function penFor(settings) {
    if (!settings?.penTotalMg) return null;
    const fixedMg = settings.penTotalMg / DOSES_PER_PEN;
    return { totalMg: settings.penTotalMg, fixedMg, mgPerClick: fixedMg / CLICKS_PER_DOSE };
  }

  // 계산기와 같다: 클릭 수는 반올림, 1회 고정 용량(60클릭)을 넘으면 이 펜으로는 맞출 수 없다.
  function clicksFor(mg, pen) {
    if (!pen || !(mg > 0)) return null;
    const clicks = Math.round(mg / pen.mgPerClick);
    return { clicks, mgActual: clicks * pen.mgPerClick, overPen: mg > pen.fixedMg + 1e-9 };
  }

  // 메모에 새 펜을 썼다고 적은 표시. 예: "2.5mg/20클릭/왼/새 펜".
  const NEW_PEN = /새\s*펜|펜\s*교체/;

  // 지금 쓰는 펜의 사용량. 펜은 기록의 첫 투약, "새 펜"이라고 적은 투약, 남은 클릭으로 맞출 수 없는 투약에서 새로 시작한다.
  // 클릭 수는 메모에 적은 값을 쓰고, 없으면 설정의 펜으로 계산한다. 하나라도 알 수 없으면 null이다.
  // today는 일 번호다. startAssumed는 펜을 언제 열었는지 메모로 확인되지 않았다는 뜻이다(기록의 첫 투약에서 시작).
  function penUsage(doses, pen, today) {
    if (!doses.length) return null;
    let current = null;
    for (const dose of doses) {
      const clicks = dose.clicks || clicksFor(dose.mg, pen)?.clicks || null;
      if (!clicks) return null;
      const marked = NEW_PEN.test(doseText(dose.note));
      if (!current || marked || current.usedClicks + clicks > PEN_TOTAL_CLICKS) {
        current = { startDate: dose.date, usedClicks: 0, doses: 0, startAssumed: !marked && !current };
      }
      current.usedClicks += clicks;
      current.doses += 1;
    }
    const remainingClicks = PEN_TOTAL_CLICKS - current.usedClicks;
    const lastClicks = doses[doses.length - 1].clicks || clicksFor(doses[doses.length - 1].mg, pen)?.clicks;
    const daysOpen = today - dayOf(current.startDate);
    return {
      ...current,
      remainingClicks,
      dosesLeft: Math.floor(remainingClicks / lastClicks),
      daysOpen,
      discardDate: dayIso(dayOf(current.startDate) + PEN_IN_USE_DAYS),
      pastInUse: daysOpen > PEN_IN_USE_DAYS,
    };
  }

  // 마지막 투약 7일 뒤가 다음 투약일이다. daysLeft가 음수면 그만큼 지났다.
  function nextDoseOf(doses, today) {
    if (!doses.length) return null;
    const day = dayOf(doses[doses.length - 1].date) + DOSE_INTERVAL_DAYS;
    return { date: dayIso(day), daysLeft: day - today };
  }

  // 그 날이나 그 앞 14일 안에 잰 근육량. 없으면 null.
  function muscleOn(series, day) {
    let found = null;
    for (const point of series || []) {
      const d = dayOf(point.date);
      if (d <= day && day - d <= 14 && Number.isFinite(point.valueKg)) found = point.valueKg;
    }
    return found;
  }

  // 첫 투약 뒤의 변화: 추세 체중과, 잰 값이 있으면 근육량. 체중이 1kg 넘게 줄었을 때만 그중 근육의 몫을 낸다.
  function sinceStart(doses, summary, endDay) {
    if (!doses.length) return null;
    const startDay = dayOf(doses[0].date);
    const byDay = new Map((summary?.series?.ewma || []).filter((p) => Number.isFinite(p.valueKg)).map((p) => [dayOf(p.date), p.valueKg]));
    const from = trendOn(byDay, startDay);
    const to = trendOn(byDay, endDay);
    if (from === null || to === null || endDay <= startDay) return null;
    const muscleSeries = summary?.series?.muscleMass || [];
    const muscleFrom = muscleOn(muscleSeries, startDay);
    const muscleTo = muscleOn(muscleSeries, endDay);
    const lastMuscleDay = muscleSeries.length ? dayOf(muscleSeries[muscleSeries.length - 1].date) : null;
    const hasMuscle = muscleFrom !== null && muscleTo !== null && lastMuscleDay > startDay;
    const weightChangeKg = to - from;
    const muscleChangeKg = hasMuscle ? muscleTo - muscleFrom : null;
    return {
      startDate: doses[0].date,
      days: endDay - startDay,
      weightChangeKg,
      weightChangePct: (weightChangeKg / from) * 100,
      muscleChangeKg,
      muscleSharePct: muscleChangeKg !== null && weightChangeKg <= -1 && muscleChangeKg < 0 ? (muscleChangeKg / weightChangeKg) * 100 : null,
    };
  }

  // 같은 용량이 이어진 구간들. 구간마다 평균 주간 감량률과 그 구간 메모를 붙인다.
  function dosePeriods(doses, ewma, endDay) {
    const byDay = new Map((ewma || []).filter((p) => Number.isFinite(p.valueKg)).map((p) => [dayOf(p.date), p.valueKg]));
    const periods = [];
    for (const dose of doses) {
      const last = periods[periods.length - 1];
      if (last && Math.abs(last.mg - dose.mg) < 1e-9) last.doses.push(dose);
      else periods.push({ mg: dose.mg, startDate: dose.date, doses: [dose] });
    }
    periods.forEach((period, i) => {
      const from = dayOf(period.startDate);
      const to = i + 1 < periods.length ? dayOf(periods[i + 1].startDate) : endDay;
      const a = trendOn(byDay, from);
      const b = trendOn(byDay, to);
      period.days = to - from;
      period.weeklyLossPct = a !== null && b !== null && to - from >= 7 ? ((a - b) / a) * 100 * (7 / (to - from)) : null;
      period.stepPct = i > 0 ? ((period.mg - periods[i - 1].mg) / periods[i - 1].mg) * 100 : null;
    });
    return periods;
  }

  // 인바디 체크포인트 비교: 체중·골격근량·체지방량·체지방률 변화와 감량 중 지방/근육 몫(%)을 계산한다.
  function compareInbody(from, to) {
    if (!from || !to) return null;
    const diff = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? round1(b - a) : null);
    const days = dayOf(to.date) - dayOf(from.date);
    const weightDeltaKg = diff(from.weightKg, to.weightKg);
    const muscleDeltaKg = diff(from.skeletalMuscleKg, to.skeletalMuscleKg);
    const fatDeltaKg = diff(from.bodyFatKg, to.bodyFatKg);
    const fatPctDelta = diff(from.bodyFatPct, to.bodyFatPct);
    const visceralDelta = diff(from.visceralFat, to.visceralFat);
    const losing = weightDeltaKg !== null && weightDeltaKg <= -0.5;
    const fatSharePct = losing && fatDeltaKg !== null && fatDeltaKg < 0 ? (fatDeltaKg / weightDeltaKg) * 100 : null;
    const muscleSharePct = losing && muscleDeltaKg !== null && muscleDeltaKg < 0 ? (muscleDeltaKg / weightDeltaKg) * 100 : null;
    let verdict = { label: '유지', tone: 'neutral' };
    if (fatDeltaKg !== null && fatDeltaKg < -0.1 && muscleDeltaKg !== null && muscleDeltaKg >= -0.05) {
      verdict = { label: '근육 유지 · 지방 감량', tone: 'good' };
    } else if (muscleSharePct !== null && muscleSharePct > 25) {
      verdict = { label: '근손실 주의', tone: 'warn' };
    } else if (fatDeltaKg !== null && fatDeltaKg < -0.1) {
      verdict = { label: '양호한 감량', tone: 'ok' };
    } else if (muscleDeltaKg !== null && muscleDeltaKg < -0.3 && (fatDeltaKg === null || fatDeltaKg >= -0.1)) {
      verdict = { label: '근손실 주의', tone: 'warn' };
    } else if (muscleDeltaKg !== null && muscleDeltaKg > 0.1 && (fatDeltaKg === null || fatDeltaKg <= 0.1)) {
      verdict = { label: '근육 증가', tone: 'good' };
    }
    return {
      fromDate: from.date,
      toDate: to.date,
      days,
      weightDeltaKg,
      muscleDeltaKg,
      fatDeltaKg,
      fatPctDelta,
      visceralDelta,
      fatSharePct,
      muscleSharePct,
      verdict,
    };
  }

  // baseline(YYYY-MM-DD)을 주면 그날 이후의 첫 측정이 비교 기준(1회차)이고, 그 전 측정은 earlier로 따로 둔다.
  function analyzeInbody(records, summary = null, { baseline = null } = {}) {
    if (!records?.length) return null;
    const dailyByDate = new Map(
      (summary?.series?.daily || [])
        .filter((p) => p && typeof p.date === 'string' && Number.isFinite(p.valueKg))
        .map((p) => [p.date, p.valueKg]),
    );
    // 같은 날짜에 메모가 여럿이면 가장 마지막(id가 큰) 기록을 쓴다.
    const byDate = new Map();
    for (const rec of records) byDate.set(rec.date, rec);
    const ordered = [...byDate.values()]
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      .map((rec) => {
        const weightKg = rec.weightKg ?? (dailyByDate.has(rec.date) ? dailyByDate.get(rec.date) : null);
        return deriveBodyComposition({ ...rec, weightKg });
      });
    const baseAt = baseline ? ordered.findIndex((rec) => rec.date >= baseline) : -1;
    const start = baseAt > 0 ? baseAt : 0;
    const withSteps = (list) => list.map((rec, i) => ({
      ...rec,
      deltaPrev: i > 0 ? compareInbody(list[i - 1], rec) : null,
    }));
    const items = withSteps(ordered.slice(start));
    const earlier = withSteps(ordered.slice(0, start));
    const first = items[0];
    const latest = items[items.length - 1];
    const prev = items.length >= 2 ? items[items.length - 2] : null;
    const sinceFirst = items.length >= 2 ? compareInbody(first, latest) : null;
    const sincePrev = prev ? compareInbody(prev, latest) : null;
    const verdict = items.length === 1 ? { label: '1회차 기준', tone: 'neutral' } : sinceFirst.verdict;
    return { count: items.length, items, earlier, first, latest, prev, sinceFirst, sincePrev, verdict };
  }

  // 메모(notes)와 옮겨 둔 파일(file, parseInbodyFile의 결과)을 합쳐 분석한다.
  function inbodyOf(notes, summary = null, file = null) {
    const fromNotes = notes ? splitNotes(notes).inbody : [];
    return analyzeInbody(mergeInbody(fromNotes, file?.records || []), summary, { baseline: file?.baseline || null });
  }

  // 같은 날 투약 메모가 여럿이면 id가 가장 큰 것만 남긴다(구간을 나눌 때만 쓴다). doses는 날짜, id 순이다.
  const onePerDay = (doses) => doses.filter((dose, i) => dose.date !== doses[i + 1]?.date);

  // 화면에 보일 분석 전체. summary는 공개 요약(series.daily, series.ewma)이다.
  // 오늘과 마지막 요약 날짜 중 늦은 쪽(asOf)보다 뒤에 적은 투약은 아직 맞지 않은 것이라 뺀다. 용량별 추세(dose-trend.js)와 같은 기준이다.
  // today(YYYY-MM-DD, KST)는 다음 투약일과 펜 사용일을 세는 기준이다. 주지 않으면 실제 오늘이다.
  // inbodyFile은 옮겨 둔 인바디 기록(parseInbodyFile의 결과)이다. 없으면 메모의 인바디 기록만 쓴다.
  function analyze(summary, notes, today = todayKst(), inbodyFile = null) {
    const daily = summary?.series?.daily || [];
    const ewma = summary?.series?.ewma || [];
    const lastDaily = daily.length ? daily[daily.length - 1].date : null;
    const asOf = lastDaily && lastDaily > today ? lastDaily : today;
    const { settings, inbody: rawInbody } = splitNotes(notes || []);
    const doses = doseNotes(notes || [], asOf);
    const inbody = analyzeInbody(mergeInbody(rawInbody, inbodyFile?.records || []), summary, { baseline: inbodyFile?.baseline || null });
    if (!lastDaily) return { settings, doses, inbody, empty: true };
    const endDay = dayOf(lastDaily);
    const losses = weeklyLosses(ewma, endDay, RULES.plateauWeeks);
    const weighIns = weighInsPerWeek(daily, endDay, RULES.plateauWeeks);
    const measuredEnough = weighIns.every((n) => n >= RULES.minWeighInsPerWeek);
    const known = losses.every((v) => v !== null);
    const plateau = measuredEnough && known ? losses.every((v) => v < RULES.plateauPct) : null; // null = 판단할 수 없음
    const tooFast = losses[0] !== null && losses[0] > RULES.fastPct;
    const calmEnough = known && losses.every((v) => v <= RULES.fastPct);
    const periods = dosePeriods(onePerDay(doses), ewma, endDay);
    const current = periods[periods.length - 1] || null;
    const weeksOnDose = current ? (endDay - dayOf(current.startDate)) / 7 : null;
    // 화면에 쓰는 "N주째". 용량별 추세와 같은 셈이고 판정에는 쓰지 않는다.
    const weekNumber = current ? Math.floor((dayOf(asOf) - dayOf(current.startDate)) / 7) + 1 : null;
    const pen = penFor(settings);
    const checks = [
      { key: 'plateau', ok: plateau === true, label: `정체 ${RULES.plateauWeeks}주 (주간 감량 ${RULES.plateauPct}% 미만)` },
      { key: 'weeks', ok: weeksOnDose !== null && weeksOnDose >= RULES.minWeeksOnDose, label: `현재 용량 ${RULES.minWeeksOnDose}주 이상` },
      { key: 'calm', ok: calmEnough, label: `최근 ${RULES.plateauWeeks}주 모두 주간 감량 ${RULES.fastPct}% 이하` },
      { key: 'measured', ok: measuredEnough, label: `주 ${RULES.minWeighInsPerWeek}회 이상 측정 (${RULES.plateauWeeks}주)` },
    ];
    const consider = Boolean(current) && checks.every((c) => c.ok);
    let next = null;
    if (current && settings?.steps?.length) {
      const mg = settings.steps.find((step) => step > current.mg + 1e-9);
      next = mg === undefined ? { mg: null, atTop: true } : { mg, atTop: false, pen: clicksFor(mg, pen) };
    }
    const todayDay = dayOf(today);
    return {
      asOf, settings, doses, periods, current, weeksOnDose, weekNumber, losses, weighIns, measuredEnough, plateau, tooFast, checks, consider,
      next, pen, currentClicks: current ? clicksFor(current.mg, pen) : null,
      nextDose: nextDoseOf(doses, todayDay),
      penUsage: penUsage(doses, pen, todayDay),
      sinceStart: sinceStart(doses, summary, endDay),
      inbody,
    };
  }

  window.GWPrivateLog = {
    decryptEnvelope, doseOf, noteClicksOf, fmtDose, fmtNoteDate, parseSettings, parseInbody, splitNotes, clicksFor, penFor, weeklyLosses, dosePeriods,
    penUsage, nextDoseOf, sinceStart, analyzeInbody, parseInbodyFile, mergeInbody, inbodyOf, analyze, RULES,
  };

  if (typeof document === 'undefined') return;

  // inbody: 옮겨 둔 인바디 기록(parseInbodyFile의 결과). 없거나 풀 수 없으면 null이다.
  // trend: 용량별 추세(GWDoseTrend.build의 결과). 메모와 요약이 둘 다 있을 때만 있다.
  const state = { notes: null, summary: null, inbody: null, trend: null };
  let inbodyTicket = 0;
  const $ = (id) => document.getElementById(id);

  // 일별·예측 차트에만 표시를 얹는다. 주간은 간결하게 두고, 용량별은 app.js가 스스로 그린다.
  const isDailyChart = (chart) => chart.canvas?.id === CHART_ID && chart.canvas.dataset.chartMode === 'daily'
    && chart.scales?.x?.type === 'linear';

  // 보이는 범위로 자른 용량 구간. 현재 구간은 오늘(asOf)에서 끝나므로 예측 구간에는 띠가 없다.
  function visibleDoseBands(chart) {
    const { chartArea: area, scales: { x } } = chart;
    const { before, periods } = state.trend;
    const bands = [];
    for (const period of before ? [before, ...periods] : periods) {
      const from = x.getPixelForValue(dayOf(period.fromDate));
      const to = x.getPixelForValue(dayOf(period.toDate));
      if (!Number.isFinite(from) || !Number.isFinite(to) || to < area.left || from > area.right) continue;
      const left = Math.max(from, area.left);
      const w = Math.min(to, area.right) - left;
      // 오늘 바꾼 용량은 폭이 0이지만 이름은 쓴다.
      if (w <= 0 && !period.current) continue;
      bands.push({ x: left, w, text: period.before ? '' : period.dose, current: period.current, shade: period.shade });
    }
    return bands;
  }

  function drawDoseLabels(chart, rootStyle) {
    const { ctx, chartArea: area } = chart;
    const bands = visibleDoseBands(chart);
    if (!bands.length) return;
    const family = window.Chart?.defaults?.font?.family || 'sans-serif';
    const fontOf = (current) => `${current ? 700 : 600} 11px ${family}`;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = rootStyle.getPropertyValue('--text-primary').trim() || '#14171F';
    // 추세선이나 인바디 세로선이 지나가도 읽히게 카드 바탕색 테두리를 두른다.
    ctx.strokeStyle = rootStyle.getPropertyValue('--surface').trim() || '#FFFFFF';
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    const widthOf = (text, current) => {
      ctx.font = fontOf(current);
      return ctx.measureText(text).width;
    };
    for (const { index, x } of window.GWDoseTrend.bandLabels(bands, widthOf, area.right)) {
      const { text, current } = bands[index];
      if (!text) continue;
      ctx.font = fontOf(current);
      ctx.globalAlpha = 1;
      ctx.strokeText(text, x, area.top + 2);
      // 회색 띠 위에서도 대비가 4.5를 넘도록 보조 글자색 대신 본문색을 옅게 쓴다(용량별 탭과 같다).
      ctx.globalAlpha = current ? 1 : 0.7;
      ctx.fillText(text, x, area.top + 2);
    }
    ctx.restore();
  }

  function drawInbodyLines(chart, rootStyle) {
    const { ctx, chartArea: area, scales: { x } } = chart;
    const inbody = mergeInbody(splitNotes(state.notes).inbody, state.inbody?.records || []);
    if (!inbody.length) return;
    const compColor = rootStyle.getPropertyValue('--primary').trim() || '#6D28D9';
    ctx.save();
    ctx.strokeStyle = compColor;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 3]);
    ctx.font = '700 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    for (const rec of inbody) {
      const px = x.getPixelForValue(dayOf(rec.date));
      if (!Number.isFinite(px) || px < area.left || px > area.right) continue;
      ctx.beginPath();
      ctx.moveTo(px, area.top);
      ctx.lineTo(px, area.bottom);
      ctx.stroke();
      const label = '인바디';
      const textW = ctx.measureText(label).width;
      const padX = 5;
      const boxW = textW + padX * 2;
      const boxH = 16;
      const bx = Math.min(Math.max(px - boxW / 2, area.left + 1), area.right - boxW - 1);
      const by = area.bottom - boxH - 2;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.strokeStyle = compColor;
      ctx.setLineDash([]);
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, by, boxW, boxH);
      ctx.fillStyle = compColor;
      ctx.fillText(label, bx + boxW / 2, by + boxH - 3);
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.25;
    }
    ctx.restore();
  }

  // 일별 차트의 표시: 데이터 뒤에 용량 구간 띠(회색과 흰색 번갈아), 앞에 인바디 세로선과 구간별 용량 글자.
  const markerPlugin = {
    id: 'gwPrivateMarkers',
    beforeDatasetsDraw(chart) {
      if (!state.trend || !isDailyChart(chart)) return;
      const { ctx, chartArea: area } = chart;
      ctx.save();
      ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--surface-subtle').trim() || '#F3F4F6';
      for (const band of visibleDoseBands(chart)) {
        if (band.shade && band.w > 0) ctx.fillRect(band.x, area.top, band.w, area.bottom - area.top);
      }
      ctx.restore();
    },
    afterDatasetsDraw(chart) {
      if (!state.notes?.length || !isDailyChart(chart)) return;
      const rootStyle = getComputedStyle(document.documentElement);
      drawInbodyLines(chart, rootStyle);
      if (state.trend) drawDoseLabels(chart, rootStyle);
    },
  };

  let registered = false;
  function registerMarkers() {
    if (registered || !window.Chart) return;
    window.Chart.register(markerPlugin);
    registered = true;
  }

  function redrawChart() {
    registerMarkers();
    window.Chart?.getChart?.(CHART_ID)?.update('none');
  }

  // 용량별 추세를 app.js에 알린다(dose-ready). reason을 주지 않으면 지금 메모와 요약으로 계산한다.
  // 둘 중 하나가 아직 없으면 보내지 않는다. 뒤에 온 쪽이 다시 부른다.
  function sendDose(reason = null) {
    let trend = null;
    if (!reason) {
      if (!state.notes || !state.summary) return;
      trend = window.GWDoseTrend.build({ notes: state.notes, daily: state.summary.series?.daily || [], today: todayKst() });
    }
    state.trend = trend;
    window.dispatchEvent(new CustomEvent('garmin-weight:dose-ready', { detail: { trend, reason: reason || (trend ? 'ready' : 'none') } }));
  }

  // 병합된 인바디 측정 기록(기준일 이전 측정 포함)을 app.js에 전달해 체성분 보정에 쓰도록 한다.
  function sendInbody(reason = null) {
    let records = [];
    if (!reason) {
      if (!state.notes) return;
      const data = inbodyOf(state.notes, state.summary, state.inbody);
      if (data) {
        records = [...(data.earlier || []), ...(data.items || [])].map((rec) => ({
          date: rec.date,
          weightKg: rec.weightKg,
          skeletalMuscleKg: rec.skeletalMuscleKg,
          bodyFatKg: rec.bodyFatKg,
          bodyFatPct: rec.bodyFatPct,
          visceralFat: rec.visceralFat,
        }));
      }
    }
    const eventReason = reason || (records.length ? 'ready' : 'none');
    window.dispatchEvent(new CustomEvent('garmin-weight:inbody-ready', { detail: { records, reason: eventReason } }));
  }

  function savedKey() {
    try {
      return localStorage.getItem(STORE_KEY) || sessionStorage.getItem(STORE_KEY) || '';
    } catch {
      return '';
    }
  }

  function storeKey(passphrase, remember) {
    try {
      localStorage.removeItem(STORE_KEY);
      sessionStorage.removeItem(STORE_KEY);
      if (passphrase) (remember ? localStorage : sessionStorage).setItem(STORE_KEY, passphrase);
    } catch {
      // 저장소를 못 쓰는 브라우저(사생활 모드 등)에서는 기억하지 않는다.
    }
  }

  function setMessage(text, tone = '') {
    const node = $('privateLogMessage');
    if (!node) return;
    node.textContent = text;
    node.dataset.tone = tone;
  }

  // 감량률(양수가 감량)을 체중 변화의 부호로 적는다: 감량 −0.80%, 증가 +0.30%.
  const pct = (v) => (v === null ? '–' : `${v > 0 ? '−' : v < 0 ? '+' : ''}${Math.abs(v).toFixed(2)}%`);

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function clickText(result, pen) {
    if (!result || !pen) return '';
    if (result.overPen) return `지금 펜(${pen.totalMg}mg, 1회 ${fmtDose(pen.fixedMg)})으로는 맞출 수 없습니다 · 펜 변경 필요`;
    return `${pen.totalMg}mg 펜 ${result.clicks}클릭 (실제 약 ${result.mgActual.toFixed(3)}mg)`;
  }

  const fmtShortDay = (iso) => fmtNoteDate(iso).slice(5);  // "12.10 (목)"
  const signedKg = (v) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(1)}kg`;
  const signedPct = (v) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(1)}%p`;
  const fmtVal = (v, digits = 1) => (Number.isFinite(v) ? v.toFixed(digits) : '–');

  function formatComparisonLine(prefix, cmp) {
    if (!cmp) return null;
    const parts = [];
    if (cmp.weightDeltaKg !== null) parts.push(`체중 ${signedKg(cmp.weightDeltaKg)}`);
    if (cmp.fatDeltaKg !== null) {
      let fat = `체지방 ${signedKg(cmp.fatDeltaKg)}`;
      if (cmp.fatSharePct !== null) fat += ` (${cmp.fatSharePct.toFixed(0)}%)`;
      parts.push(fat);
    }
    if (cmp.muscleDeltaKg !== null) {
      let mus = `골격근 ${signedKg(cmp.muscleDeltaKg)}`;
      if (cmp.muscleSharePct !== null) mus += ` (손실 ${cmp.muscleSharePct.toFixed(0)}%)`;
      parts.push(mus);
    }
    if (cmp.fatPctDelta !== null) parts.push(`체지방률 ${signedPct(cmp.fatPctDelta)}`);
    if (!parts.length) return null;
    const span = cmp.days > 0 ? `${(cmp.days / 7).toFixed(1)}주` : '같은 날';
    return `${prefix} (${span}): ${parts.join(' · ')}`;
  }

  function renderInbody() {
    const panel = $('inbodyPanel');
    const body = $('inbodyBody');
    const eyebrow = $('inbodyEyebrow');
    const verdictEl = $('inbodyVerdict');
    if (!panel || !body) return;
    body.replaceChildren();
    if (eyebrow) eyebrow.textContent = '';
    if (verdictEl) {
      verdictEl.textContent = '';
      verdictEl.dataset.tone = '';
    }
    const data = state.notes ? inbodyOf(state.notes, state.summary, state.inbody) : null;
    panel.hidden = !data;
    if (!data) return;
    const { latest, count, sinceFirst, sincePrev, items, earlier, verdict } = data;
    if (eyebrow) {
      eyebrow.textContent = `인바디 체크포인트 · ${count}회 측정 · 최근 ${fmtNoteDate(latest.date)}`;
    }
    if (verdictEl && verdict) {
      verdictEl.textContent = verdict.label;
      verdictEl.dataset.tone = verdict.tone;
      verdictEl.className = `status-badge status-badge--${verdict.tone === 'warn' ? 'guardrail' : (verdict.tone === 'good' || verdict.tone === 'ok') ? 'primary' : 'neutral'}`;
    }

    const delta = sinceFirst;
    const deltaTag = count >= 2 ? '1회차 대비' : '기준 측정';
    const cards = node('div', 'inbody-metrics');
    const specs = [
      {
        label: '골격근량',
        value: fmtVal(latest.skeletalMuscleKg),
        unit: 'kg',
        sub: delta?.muscleDeltaKg !== null && delta?.muscleDeltaKg !== undefined
          ? `${signedKg(delta.muscleDeltaKg)} · ${deltaTag}` : deltaTag,
        tone: delta?.muscleDeltaKg !== null && delta?.muscleDeltaKg < -0.3 ? 'warn'
          : delta?.muscleDeltaKg !== null && delta?.muscleDeltaKg >= 0 ? 'good' : '',
      },
      {
        label: '체지방량',
        value: fmtVal(latest.bodyFatKg),
        unit: 'kg',
        sub: delta?.fatDeltaKg !== null && delta?.fatDeltaKg !== undefined
          ? `${signedKg(delta.fatDeltaKg)} · ${deltaTag}` : deltaTag,
        tone: delta?.fatDeltaKg !== null && delta?.fatDeltaKg < 0 ? 'good'
          : delta?.fatDeltaKg !== null && delta?.fatDeltaKg > 0.3 ? 'warn' : '',
      },
      {
        label: '체지방률',
        value: fmtVal(latest.bodyFatPct),
        unit: '%',
        sub: delta?.fatPctDelta !== null && delta?.fatPctDelta !== undefined
          ? `${signedPct(delta.fatPctDelta)} · ${deltaTag}` : deltaTag,
        tone: delta?.fatPctDelta !== null && delta?.fatPctDelta < 0 ? 'good'
          : delta?.fatPctDelta !== null && delta?.fatPctDelta > 0.5 ? 'warn' : '',
      },
      {
        label: '체중',
        value: fmtVal(latest.weightKg),
        unit: latest.visceralFat !== null ? `kg · 내장지방 ${latest.visceralFat} Lv` : 'kg',
        sub: delta?.weightDeltaKg !== null && delta?.weightDeltaKg !== undefined
          ? `${signedKg(delta.weightDeltaKg)} · ${deltaTag}` : deltaTag,
        tone: '',
      },
    ];
    for (const spec of specs) {
      const card = node('div', 'inbody-metric');
      const valueLine = node('span', 'metric-value-line');
      valueLine.append(
        node('span', 'metric-value', spec.value),
        node('span', 'metric-unit', spec.unit),
      );
      card.append(
        node('span', 'metric-label', spec.label),
        valueLine,
      );
      const sub = node('span', 'metric-sub inbody-metric-sub', spec.sub);
      if (spec.tone) sub.dataset.tone = spec.tone;
      card.append(sub);
      cards.append(card);
    }
    body.append(cards);

    const summaryBox = node('div', 'inbody-summary');
    if (count === 1) {
      summaryBox.append(node('p', 'inbody-note',
        `${fmtNoteDate(latest.date)} 1회차 기준 기록입니다. 다음 인바디 측정 메모를 추가하면 골격근(근손실)과 체지방량 변화를 비교합니다.`));
    } else {
      const firstLine = formatComparisonLine('1회차 대비 누적 변화', sinceFirst);
      if (firstLine) {
        const p = node('p', verdict?.tone === 'warn' ? 'inbody-line is-warn' : 'inbody-line', firstLine);
        summaryBox.append(p);
      }
      if (count >= 3) {
        const prevLine = formatComparisonLine('직전 측정 대비', sincePrev);
        if (prevLine) summaryBox.append(node('p', 'inbody-note', prevLine));
      }
    }
    body.append(summaryBox);

    body.append(inbodyTable(items));
    // 비교 기준보다 앞선 측정은 접어 둔다(옮겨 둔 기록에 기준일이 있을 때만 생긴다).
    if (earlier.length) {
      const more = node('details', 'inbody-earlier');
      const years = [earlier[0].date.slice(0, 4), earlier[earlier.length - 1].date.slice(0, 4)];
      const span = years[0] === years[1] ? years[0] : `${years[0]}–${years[1]}`;
      more.append(node('summary', '', `이전 측정 ${earlier.length}회 · ${span}`), inbodyTable(earlier));
      body.append(more);
    }
  }

  // 측정 이력 표. 최근 것이 위에 오고, 괄호 안은 바로 앞 측정과의 차이다.
  function inbodyTable(list) {
    const wrap = node('div', 'inbody-table-wrap');
    const table = node('table', 'inbody-table');
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const col of ['측정일', '체중', '골격근', '체지방량', '체지방률', '내장지방']) {
      headRow.append(node('th', '', col));
    }
    thead.append(headRow);
    table.append(thead);
    const tbody = document.createElement('tbody');
    const withStep = (val, unit, d, fmtDelta) => {
      if (!Number.isFinite(val)) return '–';
      const base = `${val.toFixed(1)}${unit}`;
      return Number.isFinite(d) ? `${base} (${fmtDelta(d)})` : base;
    };
    for (const rec of [...list].reverse()) {
      const tr = document.createElement('tr');
      const d = rec.deltaPrev;
      tr.append(
        node('td', 'inbody-col-date', fmtNoteDate(rec.date)),
        node('td', '', withStep(rec.weightKg, 'kg', d?.weightDeltaKg, signedKg)),
        node('td', '', withStep(rec.skeletalMuscleKg, 'kg', d?.muscleDeltaKg, signedKg)),
        node('td', '', withStep(rec.bodyFatKg, 'kg', d?.fatDeltaKg, signedKg)),
        node('td', '', withStep(rec.bodyFatPct, '%', d?.fatPctDelta, signedPct)),
        node('td', '', Number.isFinite(rec.visceralFat) ? String(rec.visceralFat) : '–'),
      );
      tbody.append(tr);
    }
    table.append(tbody);
    wrap.append(table);
    return wrap;
  }

  const whenText = (daysLeft) => (daysLeft > 1 ? `${daysLeft}일 뒤` : daysLeft === 1 ? '내일' : daysLeft === 0 ? '오늘' : `${-daysLeft}일 지남`);

  function nextDoseText(next) {
    if (!next) return null;
    return { text: `다음 투약 ${fmtShortDay(next.date)} · ${whenText(next.daysLeft)}`, warn: next.daysLeft < 0 };
  }

  function penText(usage) {
    if (!usage) return null;
    const opened = `${fmtShortDay(usage.startDate)} ${usage.startAssumed ? '첫 기록' : '개봉'}`;
    const left = `남은 ${usage.remainingClicks}클릭(지금 용량 ${usage.dosesLeft}회분)`;
    if (usage.pastInUse) {
      return { text: `지금 펜: ${opened} · ${usage.daysOpen}일째 · ${left} · 사용 기한(첫 사용 뒤 ${PEN_IN_USE_DAYS}일) 지남`, warn: true };
    }
    return { text: `지금 펜: ${opened} · ${usage.daysOpen}일째 · ${left} · ${fmtShortDay(usage.discardDate)}까지 사용`, warn: false };
  }

  function sinceStartText(since) {
    if (!since) return null;
    const weeks = (since.days / 7).toFixed(1);
    let text = `첫 투약 뒤 ${weeks}주: 추세 체중 ${signedKg(since.weightChangeKg)} (${pct(-since.weightChangePct)})`;
    if (since.muscleChangeKg !== null) {
      text += ` · 근육량 ${signedKg(since.muscleChangeKg)}`;
      if (since.muscleSharePct !== null) text += ` (줄어든 체중의 ${since.muscleSharePct.toFixed(0)}%)`;
    }
    return { text, warn: false };
  }

  // "3월 16일(토)". 투약 상태 카드는 문장처럼 읽히도록 이 모양을 쓴다.
  function fmtKoreanDay(iso, withWeekday = true) {
    const [, m, d] = iso.split('-').map(Number);
    return `${m}월 ${d}일${withWeekday ? fmtNoteDate(iso).slice(11) : ''}`;
  }

  // 투약 상태 카드에 쓰는 클릭 수. 자세한 계산(펜 총량, 실제 mg)은 비공개 기록에 있다.
  function shortClicks(result) {
    if (!result) return '';
    return result.overPen ? ' · 지금 펜으로는 맞출 수 없음' : ` · ${result.clicks}클릭`;
  }

  function nextDoseRow(a) {
    const lastDose = a.doses[a.doses.length - 1];
    // 펜 설정이 없으면 마지막 투약 메모에 적은 클릭 수를 쓴다.
    const clicks = a.currentClicks ? shortClicks(a.currentClicks) : lastDose.clicks ? ` · ${lastDose.clicks}클릭` : '';
    return {
      term: '다음 투약',
      strong: `${fmtKoreanDay(a.nextDose.date)} · ${whenText(a.nextDose.daysLeft)}`,
      small: `${fmtDose(a.current.mg)}${clicks}`,
      tone: a.nextDose.daysLeft < 0 ? 'is-warn' : '',
    };
  }

  function stepUpRow(a) {
    const term = '증량 조건';
    if (a.consider) {
      let small = '설정 메모에 단계표가 없어 다음 용량을 표시하지 않습니다.';
      if (a.next?.atTop) small = '현재 용량이 단계표의 마지막 칸입니다.';
      else if (a.next) small = `단계표의 다음 용량 ${fmtDose(a.next.mg)}${shortClicks(a.next.pen)}`;
      return { term, strong: '증량을 고려할 때입니다', small, tone: 'is-consider' };
    }
    const unmet = a.checks.filter((check) => !check.ok).map((check) => {
      if (check.key === 'plateau') return `정체 ${RULES.plateauWeeks}주`;
      // "N주째"와 헷갈리지 않게 4주가 채워지는 날짜를 붙인다. 판정은 요약의 마지막 날로 세므로, 그날이 되었는데도
      // 미충족이면 요약이 아직 그날까지 오지 않은 것이다.
      if (check.key === 'weeks') {
        const day = dayOf(a.current.startDate) + RULES.minWeeksOnDose * 7;
        return `${check.label}(${day <= dayOf(a.asOf) ? '다음 동기화 때 반영' : `${fmtKoreanDay(dayIso(day), false)}부터`})`;
      }
      return check.label;
    });
    return { term, strong: `${a.checks.length}개 중 ${a.checks.length - unmet.length}개 충족`, small: `남은 조건: ${unmet.join(', ')}`, tone: '' };
  }

  function penRow(usage) {
    if (!usage) return null;
    const term = '펜';
    const until = fmtKoreanDay(usage.discardDate);
    if (usage.pastInUse) {
      return { term, strong: '사용 기한 지남', small: `기한 ${until} · ${usage.dosesLeft}회분(${usage.remainingClicks}클릭) 남음`, tone: 'is-warn' };
    }
    return { term, strong: `${usage.dosesLeft}회분 남음`, small: `${until}까지 사용 · ${usage.remainingClicks}클릭 남음`, tone: '' };
  }

  // 투약 상태 카드. 잠금이 풀린 동안에만 보인다.
  function renderBrief() {
    const box = $('privateBrief');
    if (!box) return;
    box.replaceChildren();
    const a = state.notes && state.summary ? analyze(state.summary, state.notes) : null;
    box.hidden = !a || a.empty || !a.current;
    if (box.hidden) return;
    const head = node('div', 'card-head');
    const more = node('button', 'pill-btn private-brief-more', '기록 · 증량 점검');
    more.type = 'button';
    more.addEventListener('click', () => {
      const panel = $('privateLog');
      if (!panel) return;
      panel.open = true;
      panel.scrollIntoView({ block: 'start' });
    });
    head.append(node('h2', 'card-title', '투약 상태'), more);
    const list = node('dl', 'dose-status');
    for (const row of [nextDoseRow(a), stepUpRow(a), penRow(a.penUsage)]) {
      if (!row) continue;
      const line = node('div');
      const value = node('dd', row.tone);
      value.append(node('strong', '', row.strong), node('small', '', row.small));
      line.append(node('dt', '', row.term), value);
      list.append(line);
    }
    box.append(head, list);
  }

  // 용량 분석. 공개 요약의 체중 추세와 푼 메모로 이 브라우저 안에서만 계산한다.
  function renderAnalysis() {
    renderInbody();
    renderBrief();
    const box = $('privateLogAnalysis');
    if (!box) return;
    box.replaceChildren();
    if (!state.notes || !state.summary) return;
    const a = analyze(state.summary, state.notes);
    if (a.empty) return;
    if (!a.current) {
      box.append(node('p', 'private-log-note', '용량(mg)이 적힌 투약 메모가 없어 용량 분석을 하지 않습니다.'));
      return;
    }
    const head = node('p', 'private-log-now');
    head.textContent = `현재 ${fmtDose(a.current.mg)} · ${a.weekNumber}주째`;
    const clicks = clickText(a.currentClicks, a.pen);
    if (clicks) head.textContent += ` · ${clicks}`;
    box.append(head);
    if (a.settings?.penProblem) box.append(node('p', 'private-log-warn', a.settings.penProblem));
    const lastDose = a.doses[a.doses.length - 1];
    if (lastDose?.clicks && a.currentClicks && !a.currentClicks.overPen && lastDose.clicks !== a.currentClicks.clicks) {
      box.append(node('p', 'private-log-warn',
        `최근 투약 메모에는 ${lastDose.clicks}클릭으로 적혀 있습니다. 지금 펜 기준 ${fmtDose(a.current.mg)}은 ${a.currentClicks.clicks}클릭입니다.`));
    }

    for (const line of [nextDoseText(a.nextDose), penText(a.penUsage), sinceStartText(a.sinceStart)]) {
      if (line) box.append(node('p', line.warn ? 'private-log-warn' : 'private-log-note', line.text));
    }

    box.append(node('p', 'private-log-note', `주간 변화(추세 기준, 최근 주부터): ${a.losses.map(pct).join(' · ')} · 측정 ${a.weighIns.join(' · ')}회`));
    if (a.tooFast) box.append(node('p', 'private-log-warn', `최근 1주 감량이 ${a.losses[0].toFixed(2)}%로 ${RULES.fastPct}%를 넘었습니다.`));
    const plateauText = a.plateau === null ? '판단할 수 없음(측정이 모자랍니다)' : a.plateau ? '정체' : '정체 아님';
    box.append(node('p', 'private-log-note', `정체 판정(${RULES.plateauWeeks}주 연속 ${RULES.plateauPct}% 미만): ${plateauText}`));

    const list = node('ul', 'private-log-checks');
    for (const check of a.checks) {
      const item = node('li', check.ok ? 'is-ok' : 'is-no', `${check.ok ? '✓' : '✗'} ${check.label}`);
      list.append(item);
    }
    box.append(list);

    if (a.consider) {
      const card = node('div', 'private-log-consider');
      card.append(node('p', 'private-log-consider-title', '증량을 고려할 때입니다'));
      if (!a.next) card.append(node('p', '', '설정 메모에 단계표가 없어 다음 용량을 표시하지 않습니다.'));
      else if (a.next.atTop) card.append(node('p', '', '현재 용량이 단계표의 마지막 칸입니다.'));
      else {
        const line = `단계표의 다음 용량 ${fmtDose(a.next.mg)}`;
        const nextClicks = clickText(a.next.pen, a.pen);
        card.append(node('p', '', nextClicks ? `${line} · ${nextClicks}` : `${line} · 설정 메모에 펜 총량을 적으면 클릭 수가 나옵니다.`));
      }
      card.append(node('p', 'private-log-fine', '용량 결정은 처방 의료진과 상의하세요. 클릭으로 나눠 맞추는 것은 허가 외 사용이고, 이 펜은 고정 용량 투여용으로 설계되어 있습니다.'));
      box.append(card);
    }

    // 구간의 기간과 체중 변화는 체중 추이의 용량별 목록에 있다.
    const table = node('table', 'private-log-periods');
    const header = node('tr');
    for (const title of ['용량', '시작', '증량 폭', '메모']) header.append(node('th', '', title));
    table.append(header);
    for (const period of [...a.periods].reverse()) {
      const row = node('tr');
      const memo = period.doses.map((d) => doseText({ content: d.note.content }).trim()).filter(Boolean).join(' / ');
      row.append(
        node('td', '', fmtDose(period.mg)),
        node('td', '', fmtNoteDate(period.startDate)),
        node('td', '', period.stepPct === null ? '–' : `${period.stepPct < 0 ? '−' : '+'}${Math.abs(period.stepPct).toFixed(0)}%`),
        node('td', 'private-log-memo', memo),
      );
      table.append(row);
    }
    const tableWrap = node('div', 'private-periods-wrap');
    tableWrap.append(table);
    box.append(tableWrap);
  }

  function renderList() {
    const list = $('privateLogList');
    if (!list) return;
    list.replaceChildren();
    const notes = [...(state.notes || [])].reverse();
    for (const note of notes) {
      const item = document.createElement('li');
      item.className = 'private-log-item';
      const head = document.createElement('div');
      head.className = 'private-log-head';
      const when = document.createElement('span');
      when.className = 'private-log-date';
      when.textContent = fmtNoteDate(note.date);
      const title = document.createElement('span');
      title.className = 'private-log-title';
      title.textContent = note.title || '(제목 없음)';
      head.append(when, title);
      const mg = doseOf(note);
      if (mg !== null) {
        const chip = document.createElement('span');
        chip.className = 'private-log-dose';
        chip.textContent = fmtDose(mg);
        head.append(chip);
      }
      if (parseInbody(note)) {
        const chip = document.createElement('span');
        chip.className = 'private-log-inbody';
        chip.textContent = '인바디';
        head.append(chip);
      }
      item.append(head);
      if (note.content) {
        const body = document.createElement('p');
        body.className = 'private-log-content';
        body.textContent = note.content;
        item.append(body);
      }
      list.append(item);
    }
    $('privateLogEmpty').hidden = notes.length > 0;
  }

  function showUnlocked(unlocked) {
    const gate = $('privateLogVaultGate');
    if (gate && unlocked) {
      gate.hidden = true;
      gate.replaceChildren();
    }
    $('privateLogForm').hidden = unlocked || vaultMode;
    $('privateLogView').hidden = !unlocked;
  }

  // 잠금은 두 번 알려질 수 있다. 이미 있는 입력 칸은 다시 만들지 않고, 새 안내가 없으면 앞의 안내를 남긴다.
  let vaultEntry = null;
  function showVaultGate(error) {
    vaultMode = true;
    const gate = $('privateLogVaultGate');
    $('privateLogForm').hidden = true;
    $('privateLogView').hidden = true;
    if (!gate || !window.Vault) return;
    gate.hidden = false;
    const code = error && error.code;
    const msg = code === 'stale' ? window.Vault.message(error)
      : code === 'expired' ? '만료되었습니다. 코드를 다시 넣어 주세요.' : '';
    if (vaultEntry && gate.contains(vaultEntry.form)) {
      if (msg) vaultEntry.setMessage(msg);
      return;
    }
    vaultEntry = window.Vault.mountEntry(gate, { message: msg, onUnlocked: () => { if (state.notes === null) openViaVault(); } });
  }

  function applyNotes(notes, viaVault) {
    const valid = notes.filter((n) => n && isIsoDate(n.date));
    const unchanged = state.notes !== null && JSON.stringify(valid) === JSON.stringify(state.notes);
    unlockedViaVault = viaVault;
    setMessage(`${valid.length}건`);
    // 메모만 다시 받은 때는 이미 연 인바디 기록을 그대로 쓴다(바뀌지 않는 파일이다).
    if (vaultMode && window.Vault && !state.inbody) loadInbodyFile();
    // 다시 받은 메모가 같으면 화면을 건드리지 않는다.
    if (unchanged) return;
    state.notes = valid;
    renderList();
    renderAnalysis();
    showUnlocked(true);
    sendDose();
    sendInbody();
    redrawChart();
  }

  // JSON 파일 하나를 받는다. 응답이 10초 안에 다 오지 않으면 그만둔다. controller를 주면 부른 쪽에서도 멈출 수 있다.
  async function getJson(url, controller = new AbortController()) {
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(`${url}?ts=${Date.now()}`, { cache: 'no-store', signal: controller.signal });
      return { status: response.status, raw: response.ok ? await response.json() : null };
    } finally {
      clearTimeout(timer);
    }
  }

  // 옮겨 둔 인바디 기록을 받아 메모 기록에 합친다. 파일이 없거나 풀 수 없으면 메모 기록만 보여 준다.
  // 받는 사이에 잠갔거나 다시 열었으면 결과를 버린다.
  async function loadInbodyFile() {
    const ticket = ++inbodyTicket;
    let file = null;
    try {
      const { raw } = await getJson(INBODY_URL);
      if (isVaultEnvelope(raw)) file = parseInbodyFile(await window.Vault.decryptEnvelope(raw, INBODY_SITE_NAME));
    } catch {
      file = null;
    }
    if (ticket !== inbodyTicket || state.notes === null) return;
    state.inbody = file;
    renderInbody();
    sendInbody();
    redrawChart();
  }

  // 메모를 여는 일은 한 번에 하나만 한다. 여는 중에 또 부르면 하던 일을 같이 기다리고,
  // 비밀번호를 새로 넣으면 새 일이 앞의 일을 대신한다. 받는 사이에 잠그면 결과를 버린다.
  let openTicket = 0;
  let opening = null;
  let openedAt = 0;
  const isCurrent = (job) => job.ticket === openTicket;

  // typed: 넣은(또는 이 브라우저에 남은) 비밀번호·코드로 여는 일. 새로고침이나 garmin-weight:locked가 버리지 않는다.
  function startOpening(quiet, work, { typed = false } = {}) {
    cancelOpening();
    const job = { ticket: openTicket, quiet, typed, controller: new AbortController(), promise: null };
    opening = job;
    openedAt = Date.now();
    job.promise = work(job).finally(() => {
      if (opening === job) opening = null;
    });
    return job.promise;
  }

  function cancelOpening() {
    openTicket += 1;
    opening?.controller.abort();
    opening = null;
  }

  // 열지 못했다. 이미 연 메모가 있으면(다시 받던 중이면) 그대로 둔다.
  function openFailed(job, message) {
    if (!isCurrent(job)) return false;
    if (message !== undefined && !job.quiet) setMessage(message, 'error');
    if (state.notes === null) sendDose('failed');
    return false;
  }

  async function fetchNotes(job) {
    try {
      const { status, raw } = await getJson(DATA_URL, job.controller);
      if (status === 404) return { problem: '아직 저장된 기록이 없습니다.' };
      if (status < 200 || status > 299) return { problem: `기록을 받지 못했습니다 (${status}).` };
      return { raw };
    } catch (error) {
      return { problem: error?.name === 'SyntaxError' ? '기록을 열 수 없습니다.' : '기록을 받지 못했습니다. 연결을 확인해 주세요.' };
    }
  }

  function openViaVault({ quiet = false } = {}) {
    if (!window.Vault) return Promise.resolve(false);
    if (!quiet) setMessage('여는 중…');
    if (opening) {
      if (!quiet) opening.quiet = false;
      return opening.promise;
    }
    return startOpening(quiet, async (job) => {
      const { raw, problem } = await fetchNotes(job);
      if (!isCurrent(job)) return false;
      if (problem) return openFailed(job, problem);
      if (!isVaultEnvelope(raw)) return openFailed(job);
      vaultMode = true;
      // v2(vault)에서는 localStorage·sessionStorage에 비밀번호 평문을 남기지 않는다.
      storeKey('', false);
      let payload;
      try {
        payload = await window.Vault.decryptEnvelope(raw, DATA_SITE_NAME);
        if (!payload || !Array.isArray(payload.notes)) throw new Error('format');
      } catch (error) {
        const needsCode = error && error.name === 'VaultError' && ['locked', 'stale', 'expired'].includes(error.code);
        if (!needsCode) return openFailed(job, '기록을 열 수 없습니다.');
        // 푸는 중에 열쇠가 바뀐 것이 드러나면 Vault가 먼저 잠금을 알려 이 일은 이미 버려졌다. 그래도 이유는 보여 준다.
        if (state.notes === null && (!opening || opening === job)) {
          setMessage('');
          showVaultGate(error);
        }
        return openFailed(job);
      }
      if (!isCurrent(job)) return false;
      applyNotes(payload.notes, true);
      return true;
    });
  }

  function unlock(passphrase, remember, { quiet = false } = {}) {
    setMessage('여는 중…');
    return startOpening(false, async (job) => {
      const { raw, problem } = await fetchNotes(job);
      if (!isCurrent(job)) return false;
      if (problem) return openFailed(job, problem);
      const viaVault = Boolean(isVaultEnvelope(raw) && window.Vault);
      let payload;
      try {
        if (viaVault) {
          vaultMode = true;
          storeKey('', false);
          await window.Vault.unlockWithCode(passphrase, { remember });
          payload = await window.Vault.decryptEnvelope(raw, DATA_SITE_NAME);
          if (!payload || !Array.isArray(payload.notes)) throw new Error('format');
        } else {
          payload = await decryptEnvelope(raw, passphrase);
        }
      } catch (error) {
        if (!isCurrent(job)) return false;
        const wrongKey = viaVault ? error?.code === 'code' : error.message === 'key';
        if (quiet && wrongKey) setMessage('');
        else if (viaVault) setMessage(window.Vault.message(error), 'error');
        else setMessage(wrongKey ? '비밀번호가 맞지 않습니다.' : '기록을 열 수 없습니다.', 'error');
        if (viaVault) showVaultGate(error);
        else if (wrongKey) storeKey('', false);
        return openFailed(job);
      }
      if (!isCurrent(job)) return false;
      if (viaVault) $('privateLogInput').value = '';
      else storeKey(passphrase, remember);
      applyNotes(payload.notes, viaVault);
      return true;
    }, { typed: true });
  }

  // 요약을 새로 받으면 메모도 다시 받는다(vault로 연 경우만). 처음 열 때 두 번 받지 않도록, 연 뒤의 첫 요약과
  // 방금 받은 메모가 있는 동안의 뒤따르는 요약(저장본 다음에 오는 새 요약)은 넘긴다. 사용자가 누른 새로고침은 넘기지 않고,
  // 앞 요청이 아직 끝나지 않았으면 그것을 버리고 새로 받는다.
  const REFETCH_AFTER_MS = 60 * 1000;
  let summarySeen = false;
  function refetchNotes() {
    const first = !summarySeen;
    summarySeen = true;
    // 첫 요약이어도 메모가 이미 실패로 끝났으면 다시 받는다. 아직 연 적이 없으면 init()이 연다.
    if (first && (!openedAt || opening || state.notes !== null)) return;
    if (!window.Vault?.isUnlocked('me')) return;
    if (state.notes !== null && !unlockedViaVault) return;
    const asked = document.querySelector('.app')?.dataset.busy === 'true';
    if (opening) {
      if (!asked || opening.typed) return;
      const { quiet } = opening;
      cancelOpening();
      openViaVault({ quiet });
    } else if (asked || Date.now() - openedAt >= REFETCH_AFTER_MS) {
      openViaVault({ quiet: true });
    }
  }

  function clearView() {
    state.notes = null;
    state.inbody = null;
    inbodyTicket += 1;
    cancelOpening();
    summarySeen = false;
    unlockedViaVault = false;
    storeKey('', false);
    $('privateLogList')?.replaceChildren();
    $('privateLogAnalysis')?.replaceChildren();
    renderInbody();
    renderBrief();
    if ($('privateLogInput')) $('privateLogInput').value = '';
    setMessage('');
    showUnlocked(false);
    if (vaultMode) showVaultGate({ code: 'locked' });
    sendDose('locked');
    sendInbody('locked');
    redrawChart();
  }

  // 비밀번호로 연 옛 형식의 기록은 공용 잠금과 상관없다.
  function clearOnLock() {
    if (unlockedViaVault || vaultMode || state.notes === null) clearView();
  }

  function lock() {
    const viaVault = unlockedViaVault;
    clearView();
    if (viaVault && window.Vault) window.Vault.lock();
  }

  function init() {
    const form = $('privateLogForm');
    if (!form) return;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const passphrase = $('privateLogInput').value;
      if (!passphrase) return;
      unlock(passphrase, $('privateLogRemember').checked);
    });
    $('privateLogLock').addEventListener('click', lock);
    $('privateLog')?.addEventListener('toggle', () => {
      if ($('privateLog').open && state.notes === null && window.Vault) {
        window.Vault.ready().then(() => {
          if (window.Vault.isUnlocked('me') || vaultMode) openViaVault({ quiet: true });
        });
      }
    });
    window.addEventListener('vault:change', (event) => {
      const type = event.detail && event.detail.type;
      if (type === 'lock') {
        clearOnLock();
      } else if (window.Vault?.isUnlocked('me') && state.notes === null) {
        openViaVault({ quiet: true });
      }
    });
    // 만료나 키 교체로 잠기면 vault:change 없이 화면만 잠긴다. 잠긴 채 열릴 때도 오므로, 연 것도 여는 중인 것도 없으면
    // 그대로 두고(왜 잠겼는지 적은 안내가 남는다) 비밀번호로 여는 중이면 끝까지 연다.
    window.addEventListener('garmin-weight:locked', () => {
      summarySeen = false;
      if (state.notes !== null || (opening && !opening.typed)) clearOnLock();
    });
    // 차트는 Chart.js가 늦게 오면 나중에 생긴다. 요약을 다시 그릴 때마다 표시도 다시 얹는다.
    window.addEventListener('garmin-weight:summary-ready', (event) => {
      state.summary = event.detail?.summary || null;
      renderAnalysis();
      sendDose();
      sendInbody();
      refetchNotes();
      setTimeout(redrawChart, 0);
    });
    document.getElementById('chartLib')?.addEventListener('load', () => setTimeout(redrawChart, 0));
    // Chart.js를 다시 받아 살아난 경우까지, 차트가 새로 생길 때마다 온다.
    window.addEventListener('garmin-weight:chart-ready', () => {
      registerMarkers();
      setTimeout(redrawChart, 0);
    });
    // 이 파일이 요약보다 늦게 왔으면 앞의 summary-ready를 놓쳤다. app.js가 가진 요약을 다시 받는다.
    window.dispatchEvent(new CustomEvent('garmin-weight:summary-request'));
    const openSaved = () => {
      const key = savedKey();
      if (!key) return;
      $('privateLogRemember').checked = (() => {
        try { return Boolean(localStorage.getItem(STORE_KEY)); } catch { return false; }
      })();
      unlock(key, $('privateLogRemember').checked, { quiet: true });
    };
    if (!window.Vault) {
      openSaved();
      return;
    }
    // 공용 잠금이 풀려 있으면 그것으로 열고, 아니면 이 브라우저에 남은 비밀번호를 써 본다. 둘 다 하면 메모를 두 번 받는다.
    window.Vault.ready().catch(() => {}).then(() => {
      if (window.Vault.isUnlocked('me')) {
        storeKey('', false);
        openViaVault({ quiet: true });
      } else {
        openSaved();
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
